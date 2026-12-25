'use strict';

/**
 * Smart Matching Algorithm
 * Scores each alumni against a student profile.
 *
 * Scoring:
 *   +3 pts per skill shared with student.skills (with alias normalization)
 *   +5 pts per student careerInterest contained in alumni.industry
 *   +3 pts per shared item between student.careerInterests & alumni.careerInterests
 *   +2 pts if alumni.mentorshipAvailability === 'Available' or 'Limited'
 *   +1 pt if same department
 */

const SKILL_ALIASES = {
    js: 'javascript',
    'javascript': 'javascript',
    ts: 'typescript',
    'typescript': 'typescript',
    py: 'python',
    node: 'nodejs',
    'node.js': 'nodejs',
    nodejs: 'nodejs',
    reactjs: 'react',
    'react.js': 'react',
    nextjs: 'nextjs',
    'next.js': 'nextjs',
    vuejs: 'vue',
    'vue.js': 'vue',
    ml: 'machine learning',
    ai: 'artificial intelligence',
    k8s: 'kubernetes',
    postgres: 'postgresql',
    mongo: 'mongodb',
    cpp: 'c++',
    csharp: 'c#',
};

const normalizeSkill = (skill) => {
    const cleaned = String(skill || '').trim().toLowerCase();
    if (!cleaned) return '';
    return SKILL_ALIASES[cleaned] || cleaned;
};

const normalizeSkillsList = (skills = []) => {
    const set = new Set();
    for (const s of skills) {
        const norm = normalizeSkill(s);
        if (norm) set.add(norm);
    }
    return [...set];
};

/** Expand a normalized skill into all known equivalent raw tokens (useful for ES keyword filters). */
const expandSkillAliases = (skill) => {
    const canonical = normalizeSkill(skill);
    if (!canonical) return [];
    const variants = new Set([String(skill).trim().toLowerCase(), canonical]);
    for (const [alias, target] of Object.entries(SKILL_ALIASES)) {
        if (target === canonical) variants.add(alias);
    }
    return [...variants];
};

const scoreAlumni = (student, alumni) => {
    let score = 0;

    const studentSkills = normalizeSkillsList(student.skills || []);
    const alumniSkillSet = new Set(normalizeSkillsList(alumni.skills || []));

    // Skill overlap
    const sharedSkills = studentSkills.filter((s) => alumniSkillSet.has(s));
    score += sharedSkills.length * 3;

    // Career interest / industry overlap
    const interests = [...new Set((student.careerInterests || []).map((i) => String(i || '').trim().toLowerCase()).filter(Boolean))];
    const alumniIndustry = (alumni.industry || '').toLowerCase();
    const alumniInterests = (alumni.careerInterests || []).map((i) => String(i || '').trim().toLowerCase());

    interests.forEach((interest) => {
        if (alumniIndustry.includes(interest)) score += 5;
        if (alumniInterests.includes(interest)) score += 3;
    });

    // Mentorship availability bonus
    if (alumni.mentorshipAvailability === 'Available' || alumni.mentorshipAvailability === 'Limited') score += 2;

    // Same department
    if (
        student.department &&
        alumni.department &&
        student.department.toLowerCase() === alumni.department.toLowerCase()
    ) score += 1;

    return score;
};

const getMatchedAlumni = (student, alumniList) => {
    return alumniList
        .map((alumni) => ({ alumni, score: scoreAlumni(student, alumni) }))
        .sort((a, b) => b.score - a.score)
        .map((item) => {
            const plain = typeof item.alumni?.toObject === 'function' ? item.alumni.toObject() : item.alumni;
            return { ...plain, matchScore: item.score };
        });
};

/**
 * Build a single-round-trip MongoDB $facet aggregation pipeline that computes
 * matchScore in the database, sorts globally across all matching alumni,
 * and paginates with $skip/$limit without the 500-document cap.
 */
const MATCH_SORT_MAP = {
    bestMatch: { matchScore: -1, rating: -1, createdAt: -1 },
    mostActive: { studentsHelped: -1, matchScore: -1, createdAt: -1 },
    mostMentored: { mentorshipsCount: -1, matchScore: -1, createdAt: -1 },
    recentlyJoined: { createdAt: -1, matchScore: -1 },
};

const buildMatchAggregationPipeline = ({ filter, student, sort = 'bestMatch', skip = 0, limit = 50 }) => {
    const studentSkills = normalizeSkillsList(student.skills || []);
    const studentInterests = [
        ...new Set(
            (student.careerInterests || [])
                .map((i) => String(i || '').trim().toLowerCase())
                .filter(Boolean)
        ),
    ];
    const studentDepartment = (student.department || '').trim().toLowerCase();

    const aliasBranches = Object.entries(SKILL_ALIASES).map(([alias, canonical]) => ({
        case: { $eq: ['$$raw', alias] },
        then: canonical,
    }));

    const normalizedSkillsExpr = {
        $map: {
            input: { $ifNull: ['$skills', []] },
            as: 's',
            in: {
                $let: {
                    vars: { raw: { $toLower: { $trim: { input: { $toString: '$$s' } } } } },
                    in: {
                        $switch: {
                            branches: aliasBranches,
                            default: '$$raw',
                        },
                    },
                },
            },
        },
    };

    const industryScoreExpr =
        studentInterests.length > 0
            ? {
                $sum: studentInterests.map((interest) => ({
                    $cond: [
                        {
                            $gte: [
                                { $indexOfCP: [{ $toLower: { $ifNull: ['$industry', ''] } }, interest] },
                                0,
                            ],
                        },
                        5,
                        0,
                    ],
                })),
            }
            : 0;

    const interestScoreExpr =
        studentInterests.length > 0
            ? {
                $multiply: [
                    {
                        $size: {
                            $setIntersection: [
                                {
                                    $map: {
                                        input: { $ifNull: ['$careerInterests', []] },
                                        as: 'ci',
                                        in: { $toLower: { $trim: { input: { $toString: '$$ci' } } } },
                                    },
                                },
                                studentInterests,
                            ],
                        },
                    },
                    3,
                ],
            }
            : 0;

    const skillScoreExpr =
        studentSkills.length > 0
            ? {
                $multiply: [
                    {
                        $size: {
                            $setIntersection: [normalizedSkillsExpr, studentSkills],
                        },
                    },
                    3,
                ],
            }
            : 0;

    const availabilityScoreExpr = {
        $cond: [{ $in: ['$mentorshipAvailability', ['Available', 'Limited']] }, 2, 0],
    };

    const deptScoreExpr = studentDepartment
        ? {
            $cond: [
                { $eq: [{ $toLower: { $ifNull: ['$department', ''] } }, studentDepartment] },
                1,
                0,
            ],
        }
        : 0;

    return [
        { $match: filter },
        {
            $addFields: {
                matchScore: {
                    $add: [
                        skillScoreExpr,
                        industryScoreExpr,
                        interestScoreExpr,
                        availabilityScoreExpr,
                        deptScoreExpr,
                    ],
                },
            },
        },
        { $sort: MATCH_SORT_MAP[sort] || MATCH_SORT_MAP.bestMatch },
        {
            $facet: {
                metadata: [{ $count: 'total' }],
                data: [
                    { $skip: skip },
                    { $limit: limit },
                    {
                        $lookup: {
                            from: 'colleges',
                            localField: 'college',
                            foreignField: '_id',
                            as: '_collegeDoc',
                        },
                    },
                    {
                        $unwind: {
                            path: '$_collegeDoc',
                            preserveNullAndEmptyArrays: true,
                        },
                    },
                    {
                        $project: {
                            name: 1,
                            profilePicture: 1,
                            company: 1,
                            designation: 1,
                            industry: 1,
                            skills: 1,
                            careerInterests: 1,
                            department: 1,
                            location: 1,
                            mentorshipAvailability: 1,
                            graduationYear: 1,
                            badges: 1,
                            bio: 1,
                            yearsOfExperience: 1,
                            mentorshipsCount: 1,
                            studentsHelped: 1,
                            rating: 1,
                            createdAt: 1,
                            matchScore: 1,
                            college: {
                                $cond: [
                                    { $ifNull: ['$_collegeDoc._id', false] },
                                    { _id: '$_collegeDoc._id', name: '$_collegeDoc.name' },
                                    '$college',
                                ],
                            },
                        },
                    },
                ],
            },
        },
    ];
};

module.exports = {
    SKILL_ALIASES,
    normalizeSkill,
    normalizeSkillsList,
    expandSkillAliases,
    getMatchedAlumni,
    scoreAlumni,
    buildMatchAggregationPipeline,
};
