'use strict';

/**
 * Match Service
 * ─────────────
 * Business logic for matching students with alumni.
 */

const User = require('../../models/User');
const {
    scoreAlumni,
    expandSkillAliases,
    buildMatchAggregationPipeline,
} = require('../../utils/matchingAlgorithm');
const { escapeRegex }       = require('../../shared/utils/escapeRegex');
const { getEsClient }       = require('../../config/elasticsearch');
const logger                = require('../../config/logger');
const { parsePagination }   = require('../../shared/utils/pagination');
const { resolveActorContext, assertSameUserCollege, assertNotBlocked } = require('../../shared/utils/tenantGuard');

const MATCH_SELECT_FIELDS =
    'name profilePicture company designation industry skills careerInterests department location.city location.country mentorshipAvailability graduationYear badges bio college yearsOfExperience mentorshipsCount studentsHelped rating createdAt';

const DIRECTORY_SELECT_FIELDS =
    'name profilePicture company designation industry skills location mentorshipAvailability graduationYear badges bio department college yearsOfExperience mentorshipsCount studentsHelped rating createdAt';

const DIRECTORY_SORT_MAP = {
    mostActive: { studentsHelped: -1, createdAt: -1 },
    mostMentored: { mentorshipsCount: -1, createdAt: -1 },
    recentlyJoined: { createdAt: -1 },
    bestMatch: { rating: -1, mentorshipsCount: -1, createdAt: -1 },
};

/**
 * Build college-scoped Elasticsearch filter clauses and optional weighted scoring
 * functions matching the student-alumni scoring weights.
 */
const buildEsQuery = ({ collegeId, excludeUserId, query = {}, student = null }) => {
    const { industry, availability, skill, search, graduationYear } = query;

    const filterClauses = [
        { term: { role: 'alumni' } },
        { term: { verificationStatus: 'Verified' } },
        { term: { isSuspended: false } },
    ];

    if (collegeId) {
        filterClauses.push({ term: { college: collegeId.toString() } });
    }
    if (industry) {
        filterClauses.push({ term: { 'industry.keyword': { value: industry, case_insensitive: true } } });
    }
    if (availability === 'true') {
        filterClauses.push({ term: { mentorshipAvailability: 'Available' } });
    }
    if (skill) {
        filterClauses.push({ term: { 'skills.keyword': { value: skill, case_insensitive: true } } });
    }
    const parsedGradYear = parseInt(graduationYear, 10);
    if (graduationYear !== undefined && graduationYear !== '' && !Number.isNaN(parsedGradYear)) {
        filterClauses.push({ term: { graduationYear: parsedGradYear } });
    }

    const boolQuery = {
        filter: filterClauses,
    };

    if (excludeUserId) {
        boolQuery.must_not = [{ ids: { values: [excludeUserId.toString()] } }];
    }

    if (search && String(search).trim()) {
        boolQuery.must = [
            {
                multi_match: {
                    query: String(search).trim(),
                    fields: ['name^3', 'company^2', 'designation^2', 'skills', 'industry'],
                    fuzziness: 'AUTO',
                    operator: 'or',
                },
            },
        ];
    }

    if (!student) {
        return { bool: boolQuery };
    }

    const functions = [];
    for (const s of student.skills || []) {
        const variants = expandSkillAliases(s);
        if (variants.length === 0) continue;
        functions.push({
            filter: {
                bool: {
                    should: variants.map((v) => ({
                        term: { 'skills.keyword': { value: v, case_insensitive: true } },
                    })),
                    minimum_should_match: 1,
                },
            },
            weight: 3,
        });
    }
    for (const interest of student.careerInterests || []) {
        if (!interest) continue;
        functions.push({
            filter: { term: { 'industry.keyword': { value: interest, case_insensitive: true } } },
            weight: 5,
        });
        functions.push({
            filter: { term: { 'careerInterests.keyword': { value: interest, case_insensitive: true } } },
            weight: 3,
        });
    }
    functions.push({
        filter: { terms: { mentorshipAvailability: ['Available', 'Limited'] } },
        weight: 2,
    });
    if (student.department) {
        functions.push({
            filter: { term: { 'department.keyword': { value: student.department, case_insensitive: true } } },
            weight: 1,
        });
    }

    return {
        function_score: {
            query: { bool: boolQuery },
            functions,
            score_mode: 'sum',
            boost_mode: search && String(search).trim() ? 'sum' : 'replace',
        },
    };
};

/**
 * Query Elasticsearch for paginated, college-scoped alumni IDs.
 * Returns null if Elasticsearch is unavailable or errors so caller falls back to MongoDB.
 */
const searchAlumniInES = async ({ collegeId, excludeUserId, query, student = null, skip = 0, limit = 50 }) => {
    const esClient = getEsClient();
    if (!esClient) return null;

    try {
        const esQuery = buildEsQuery({ collegeId, excludeUserId, query, student });
        const ES_SORT_MAP = {
            mostActive: [{ studentsHelped: 'desc' }, { _score: 'desc' }],
            mostMentored: [{ mentorshipsCount: 'desc' }, { _score: 'desc' }],
            recentlyJoined: [{ createdAt: 'desc' }, { _score: 'desc' }],
        };
        const sort = ES_SORT_MAP[query?.sort]
            || (student ? [{ _score: 'desc' }, { rating: 'desc' }] : [{ _score: 'desc' }]);

        const { hits } = await esClient.search({
            index: 'users',
            body: {
                query: esQuery,
                sort,
                from: skip,
                size: limit,
                track_total_hits: true,
                _source: false,
            },
        });

        const total = typeof hits.total === 'number' ? hits.total : (hits.total?.value ?? hits.hits.length);
        const ids = hits.hits.map((h) => h._id);
        return { ids, total };
    } catch (err) {
        try { require('../../config/metrics').recordEsFallback('users_search'); } catch (_) {}
        logger.error('[Elasticsearch] Alumni search failed, falling back to MongoDB', { error: err.message });
        return null;
    }
};

function applyMongoFilters(filter, query) {
    const { industry, availability, skill, search, graduationYear } = query;

    if (industry) filter.industry = { $regex: escapeRegex(industry), $options: 'i' };
    if (availability === 'true') filter.mentorshipAvailability = 'Available';
    if (skill) filter.skills = { $in: [new RegExp(escapeRegex(skill), 'i')] };
    const parsedGradYear = parseInt(graduationYear, 10);
    if (graduationYear !== undefined && graduationYear !== '' && !Number.isNaN(parsedGradYear)) {
        filter.graduationYear = parsedGradYear;
    }

    if (search && String(search).trim()) {
        const terms = String(search).trim().split(/\s+/).map(escapeRegex);
        filter.$and = terms.map((term) => ({
            $or: [
                { name:        { $regex: term, $options: 'i' } },
                { company:     { $regex: term, $options: 'i' } },
                { designation: { $regex: term, $options: 'i' } },
                { industry:    { $regex: term, $options: 'i' } },
                { skills:      { $regex: term, $options: 'i' } },
            ],
        }));
    }
}

/**
 * Get smart-matched alumni for logged-in student.
 * Hard boundary: Students ONLY see alumni from their own college.
 */
const getMatches = async (studentUser, query = {}) => {
    const student = await User.findById(studentUser._id).populate('college', 'name');

    if (!student || !student.college) {
        return { alumni: [], noCollege: true, collegeName: '', total: 0, totalPages: 1 };
    }

    const { page, limit, skip } = parsePagination(query, 50, 100);

    // 1. Prefer college-scoped Elasticsearch weighted search + native pagination
    const esResult = await searchAlumniInES({
        collegeId: student.college._id,
        excludeUserId: student._id,
        query,
        student,
        skip,
        limit,
    });

    if (esResult !== null) {
        if (esResult.ids.length === 0) {
            return {
                alumni: [],
                noCollege: false,
                collegeName: student.college.name,
                page,
                total: esResult.total,
                totalPages: Math.max(1, Math.ceil(esResult.total / limit)),
            };
        }

        const docs = await User.find({ _id: { $in: esResult.ids } })
            .populate('college', 'name')
            .select(MATCH_SELECT_FIELDS)
            .lean();

        const byId = new Map(docs.map((d) => [d._id.toString(), d]));
        const orderedAlumni = esResult.ids
            .map((id) => byId.get(id.toString()))
            .filter(Boolean)
            .map((doc) => ({ ...doc, matchScore: scoreAlumni(student, doc) }));

        return {
            alumni: orderedAlumni,
            noCollege: false,
            collegeName: student.college.name,
            page,
            total: esResult.total,
            totalPages: Math.max(1, Math.ceil(esResult.total / limit)),
        };
    }

    // 2. MongoDB aggregation fallback (computes matchScore and paginates in DB)
    const filter = {
        _id: { $ne: student._id },
        role: 'alumni',
        verificationStatus: 'Verified',
        isSuspended: false,
        college: student.college._id,
    };

    applyMongoFilters(filter, query);

    const pipeline = buildMatchAggregationPipeline({ filter, student, sort: query.sort, skip, limit });
    const [aggResult] = await User.aggregate(pipeline);
    const total = aggResult?.metadata?.[0]?.total || 0;
    const alumni = aggResult?.data || [];

    return {
        alumni,
        noCollege: false,
        collegeName: student.college.name,
        page,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
    };
};

/** Get unscored alumni directory (scoped to requester's college for non-admins). */
const getDirectory = async (requesterUser, query = {}) => {
    const requester = await User.findById(requesterUser._id).populate('college', 'name');

    if (!requester || (requester.role !== 'admin' && !requester.college)) {
        return { alumni: [], noCollege: true, total: 0, totalPages: 1 };
    }

    const { page, limit, skip } = parsePagination(query, 50, 100);
    const collegeId = requester.college ? requester.college._id : null;

    if (query.search && String(query.search).trim()) {
        const esResult = await searchAlumniInES({
            collegeId,
            excludeUserId: requesterUser._id,
            query,
            student: null,
            skip,
            limit,
        });

        if (esResult !== null) {
            if (esResult.ids.length === 0) {
                return {
                    alumni: [],
                    noCollege: false,
                    page,
                    total: esResult.total,
                    totalPages: Math.max(1, Math.ceil(esResult.total / limit)),
                };
            }

            const docs = await User.find({ _id: { $in: esResult.ids } })
                .populate('college', 'name')
                .select(DIRECTORY_SELECT_FIELDS)
                .lean();

            const byId = new Map(docs.map((d) => [d._id.toString(), d]));
            const orderedAlumni = esResult.ids
                .map((id) => byId.get(id.toString()))
                .filter(Boolean);

            return {
                alumni: orderedAlumni,
                noCollege: false,
                page,
                total: esResult.total,
                totalPages: Math.max(1, Math.ceil(esResult.total / limit)),
            };
        }
    }

    const filter = {
        _id: { $ne: requesterUser._id },
        role: 'alumni',
        verificationStatus: 'Verified',
        isSuspended: false,
    };

    if (collegeId) {
        filter.college = collegeId;
    }

    applyMongoFilters(filter, query);
    const mongoSort = DIRECTORY_SORT_MAP[query.sort] || DIRECTORY_SORT_MAP.bestMatch;

    const [total, alumni] = await Promise.all([
        User.countDocuments(filter),
        User.find(filter)
            .populate('college', 'name')
            .select(DIRECTORY_SELECT_FIELDS)
            .sort(mongoSort)
            .skip(skip)
            .limit(limit),
    ]);

    return { alumni, noCollege: false, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

/** Get single verified alumni public profile (college-scoped and block-checked). */
const getAlumniById = async (alumniId, requesterUser = null) => {
    const [requester, alumni] = await Promise.all([
        resolveActorContext(requesterUser),
        User.findById(alumniId)
            .populate('college', 'name exampleFormat')
            .select(`${MATCH_SELECT_FIELDS} role verificationStatus isSuspended blockedUsers linkedin`)
            .lean(),
    ]);

    if (!alumni || alumni.role !== 'alumni' || alumni.isSuspended) {
        throw Object.assign(new Error('Alumni not found'), { statusCode: 404 });
    }

    const isAdmin = requester?.role === 'admin';
    const isSelf = requester?._id && requester._id.toString() === alumni._id.toString();

    if (!isAdmin && !isSelf) {
        if (alumni.verificationStatus !== 'Verified') {
            throw Object.assign(new Error('Alumni not found'), { statusCode: 404 });
        }
        assertSameUserCollege(requester, alumni, 'Access restricted to alumni within your college');
        assertNotBlocked(requester, alumni, 'Not authorized to view this alumni profile');
    }

    delete alumni.isSuspended;
    delete alumni.blockedUsers;
    return alumni;
};

module.exports = {
    getMatches,
    getDirectory,
    getAlumniById,
    buildEsQuery,
    searchAlumniInES,
};
