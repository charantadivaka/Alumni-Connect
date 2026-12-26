'use strict';

/**
 * Job Service
 * ────────────
 * Business logic for job listings and operations.
 * Extracted from jobController.js.
 */

const Job = require('../../models/Job');
const JobApplication = require('../../models/JobApplication');
const Bookmark = require('../../models/Bookmark');
const { invalidatePattern } = require('../../config/redis');
const { escapeRegex }       = require('../../shared/utils/escapeRegex');
const { getEsClient }       = require('../../config/elasticsearch');
const logger                = require('../../config/logger');
const { syncToElasticsearch } = require('../../shared/services/searchSync');
const { parsePagination }     = require('../../shared/utils/pagination');
const { DESCRIPTION_FILE_MIMES, validateOptionalAsset } = require('../../shared/utils/fileValidation');

const JOB_CACHE_PATTERN = '__express__:*:/api/jobs*';
const ANALYTICS_CACHE_PATTERN = '__express__:*:/api/admin/analytics*';

const JOB_ALLOWED_FIELDS = [
    'title', 'company', 'companyWebsite', 'companyLinkedin', 'companyAddress',
    'location', 'jobType', 'eligibilityCriteria', 'applicableBranch', 'stipend',
    'ctc', 'otherBenefits', 'description', 'descriptionFile', 'descriptionFileName',
    'aboutCompany', 'selectionProcess', 'skills', 'salary', 'applicationLink',
    'status', 'deadline', 'companyInsights',
];

const pickJobFields = (data) => {
    const picked = {};
    for (const key of JOB_ALLOWED_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(data, key) && data[key] !== undefined) {
            picked[key] = data[key];
        }
    }
    return picked;
};

/**
 * Build a Mongoose filter object from query parameters.
 */
const buildJobFilter = ({ search, type, location, skill }) => {
    const filter = { status: 'Active' };

    if (search) {
        const terms = search.trim().split(/\s+/).filter(t => t).map(escapeRegex);
        if (terms.length > 0) {
            filter.$and = terms.map(term => ({
                $or: [
                    { title:    { $regex: term, $options: 'i' } },
                    { company:  { $regex: term, $options: 'i' } },
                    { location: { $regex: term, $options: 'i' } },
                ]
            }));
        }
    }
    if (type)     filter.jobType  = type;
    if (location) filter.location = { $regex: escapeRegex(location), $options: 'i' };
    if (skill)    filter.skills   = { $in: [new RegExp(escapeRegex(skill), 'i')] };

    return filter;
};

const buildCollegeScopeClause = (requestingUser) => {
    if (requestingUser?.role === 'admin') return null;
    if (requestingUser?.college) {
        return {
            $or: [
                { college: requestingUser.college },
                { college: null },
                { college: { $exists: false } },
            ],
        };
    }
    return {
        $or: [
            { college: null },
            { college: { $exists: false } },
        ],
    };
};

/**
 * Fetch paginated list of active jobs.
 * Uses Elasticsearch for text search (fast, fuzzy), falls back to MongoDB regex if ES errors.
 * Scoped to the requester's college for non-admins (legacy college: null jobs stay visible).
 */
const getAllJobs = async (query, requestingUser = null) => {
    const { page, limit, skip } = parsePagination(query, 50, 100);

    const filter = buildJobFilter(query);
    const collegeClause = buildCollegeScopeClause(requestingUser);
    if (collegeClause) {
        filter.$and = [...(filter.$and || []), collegeClause];
    }
    const esClient = getEsClient();

    // Override text-search part with ES results if ES is available
    if (query.search && esClient) {
        let jobIds = null;
        try {
            const mustClauses = [
                { match: { status: 'Active' } },
                {
                    multi_match: {
                        query: query.search,
                        fields: ['title^3', 'company^2', 'location', 'description'],
                        fuzziness: 'AUTO',
                        operator: 'or'
                    }
                }
            ];
            const filterClauses = [];
            if (query.type) filterClauses.push({ term: { jobType: query.type } });
            if (query.location) filterClauses.push({ match: { location: query.location } });
            if (query.skill) filterClauses.push({ match: { skills: query.skill } });
            if (requestingUser?.role !== 'admin') {
                if (requestingUser?.college) {
                    filterClauses.push({
                        bool: {
                            should: [
                                { term: { college: requestingUser.college.toString() } },
                                { bool: { must_not: { exists: { field: 'college' } } } },
                            ],
                            minimum_should_match: 1,
                        },
                    });
                } else {
                    filterClauses.push({ bool: { must_not: { exists: { field: 'college' } } } });
                }
            }

            const { hits } = await esClient.search({
                index: 'jobs',
                body: {
                    query: {
                        bool: {
                            must: mustClauses,
                            ...(filterClauses.length > 0 && { filter: filterClauses }),
                        }
                    },
                    _source: false,
                    size: 500
                }
            });
            jobIds = hits.hits.map(h => h._id);
        } catch (err) {
            try { require('../../config/metrics').recordEsFallback('jobs_search'); } catch (_) {}
            logger.error('[Elasticsearch] Job search failed, falling back to MongoDB regex', { error: err.message });
        }

        if (jobIds !== null) {
            // ES returned IDs (may be empty — honour it as a valid empty result)
            delete filter.$and;
            filter._id = { $in: jobIds };
        }
        // If jobIds is null (ES error), filter already has the MongoDB $and regex from buildJobFilter
    }

    const [total, jobs] = await Promise.all([
        Job.countDocuments(filter),
        Job.find(filter)
            .populate('postedBy', 'name company designation profilePicture')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit),
    ]);

    return { jobs, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) };
};

/** Fetch a single job by ID (Active is public; Paused/Closed accessible to applicant, poster, or admin). */
const getJobById = async (id, requestingUser = null) => {
    const job = await Job.findById(id)
        .select('-reports')
        .populate('postedBy', 'name company designation profilePicture linkedin');
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });

    const isAdmin = requestingUser?.role === 'admin';
    if (!isAdmin && job.college) {
        const userCollegeId = requestingUser?.college ? requestingUser.college.toString() : null;
        if (!userCollegeId || job.college.toString() !== userCollegeId) {
            throw Object.assign(new Error('Access restricted to jobs within your college'), { statusCode: 403 });
        }
    }

    if (job.status !== 'Active') {
        const reqUserId = requestingUser?._id?.toString();
        const isOwner = Boolean(reqUserId && job.postedBy?._id?.toString() === reqUserId);
        let isApplicant = false;
        if (!isAdmin && !isOwner && reqUserId) {
            isApplicant = Boolean(await JobApplication.exists({ job: id, applicant: reqUserId }));
        }
        if (!isAdmin && !isOwner && !isApplicant) {
            throw Object.assign(new Error('Job not found'), { statusCode: 404 });
        }
    }

    return job;
};

/**
 * Create a new job posting.
 * Enforces that alumni can only post for their own company.
 */
const createJob = async (data, user) => {
    if (data.descriptionFile) {
        validateOptionalAsset(data.descriptionFile, {
            allowedMimes: DESCRIPTION_FILE_MIMES,
            maxBytes: 5 * 1024 * 1024,
            label: 'Description file',
        });
    }

    if (user.role === 'alumni') {
        if (!user.company) {
            throw Object.assign(
                new Error('Please update your profile with your company name before posting jobs.'),
                { statusCode: 400 }
            );
        }
        if (data.company && data.company.toLowerCase().trim() !== user.company.toLowerCase().trim()) {
            throw Object.assign(
                new Error(`You can only post jobs for your company (${user.company}).`),
                { statusCode: 400 }
            );
        }
    }

    const safeData = pickJobFields(data);
    const job = await Job.create({ ...safeData, postedBy: user._id, college: user.college || null });
    await Promise.all([
        invalidatePattern(JOB_CACHE_PATTERN),
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
    ]);
    return job;
};

/** Update an existing job — only the owner or admin can update. */
const updateJob = async (jobId, data, user) => {
    if (data.descriptionFile) {
        validateOptionalAsset(data.descriptionFile, {
            allowedMimes: DESCRIPTION_FILE_MIMES,
            maxBytes: 5 * 1024 * 1024,
            label: 'Description file',
        });
    }

    const job = await Job.findById(jobId);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });

    // Allow admin to edit any job (e.g. for moderation); otherwise only owner can update
    if (job.postedBy?.toString() !== user._id.toString() && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    if (user.role === 'alumni' && data.company) {
        if (!user.company) {
            throw Object.assign(
                new Error('Please update your profile with your company name before updating jobs.'),
                { statusCode: 400 }
            );
        }
        if (data.company.toLowerCase().trim() !== user.company.toLowerCase().trim()) {
            throw Object.assign(
                new Error(`You can only post jobs for your company (${user.company}).`),
                { statusCode: 400 }
            );
        }
    }

    const safeData = pickJobFields(data);
    const updated = await Job.findByIdAndUpdate(jobId, safeData, { new: true, runValidators: true });
    if (updated) {
        syncToElasticsearch('jobs', updated._id, {
            title: updated.title,
            company: updated.company,
            description: updated.description,
            location: updated.location,
            jobType: updated.jobType,
            skills: updated.skills,
            status: updated.status,
            college: updated.college ? updated.college.toString() : null,
        }).catch(() => {});
    }
    await Promise.all([
        invalidatePattern(JOB_CACHE_PATTERN),
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
    ]);
    return updated;
};

/** Delete a job — owner or admin only; cascades applications & bookmarks. */
const deleteJob = async (jobId, user) => {
    const job = await Job.findById(jobId);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });

    const isOwner = job.postedBy?.toString() === user._id.toString();
    if (!isOwner && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    await job.deleteOne();
    await Promise.all([
        JobApplication.deleteMany({ job: jobId }),
        Bookmark.deleteMany({ refId: jobId, refModel: 'Job' }),
        invalidatePattern(JOB_CACHE_PATTERN),
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
    ]);
};

/** Get jobs posted by the current user with application counts (bounded pagination). */
const getMyJobs = async (userId, query = {}) => {
    const { page, limit, skip } = parsePagination(query, 50, 100);
    const filter = { postedBy: userId };

    const [total, myJobs] = await Promise.all([
        Job.countDocuments(filter),
        Job.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ]);
    const jobIds = myJobs.map(j => j._id);

    const counts = jobIds.length > 0
        ? await JobApplication.aggregate([
            { $match: { job: { $in: jobIds } } },
            { $group: { _id: '$job', count: { $sum: 1 } } }
        ])
        : [];

    const countMap = counts.reduce((acc, curr) => ({ ...acc, [curr._id]: curr.count }), {});

    const jobs = myJobs.map(j => ({
        ...j,
        applicationCount: countMap[j._id] || 0
    }));

    if (query && (query.page !== undefined || query.limit !== undefined)) {
        return { jobs, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
    }
    return jobs;
};

/** Duplicate an existing job (owner or admin). Strips moderation reports. */
const duplicateJob = async (jobId, actorOrId) => {
    const userId = actorOrId?._id ? actorOrId._id.toString() : String(actorOrId);
    const isAdmin = actorOrId?.role === 'admin';

    const original = await Job.findById(jobId).lean();
    if (!original) throw Object.assign(new Error('Job not found'), { statusCode: 404 });
    if (original.postedBy?.toString() !== userId && !isAdmin) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    delete original._id;
    delete original.createdAt;
    delete original.updatedAt;
    delete original.__v;
    delete original.reports;

    if (isAdmin && !original.postedBy) {
        original.postedBy = userId;
    }
    original.title = `${original.title} (Copy)`;
    original.status = 'Paused'; // Default duplicated jobs to Paused so they aren't immediately live

    const duplicated = await Job.create(original);
    await Promise.all([
        invalidatePattern(JOB_CACHE_PATTERN),
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
    ]);
    return duplicated;
};

/** Update a job's status (owner or admin). */
const updateJobStatus = async (jobId, actorOrId, newStatus) => {
    const userId = actorOrId?._id ? actorOrId._id.toString() : String(actorOrId);
    const isAdmin = actorOrId?.role === 'admin';

    const validStatuses = ['Active', 'Paused', 'Closed', 'Scheduled'];
    if (!validStatuses.includes(newStatus)) {
        throw Object.assign(new Error('Invalid status'), { statusCode: 400 });
    }

    const job = await Job.findById(jobId);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });

    if (job.postedBy?.toString() !== userId && !isAdmin) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    job.status = newStatus;
    await job.save();
    await Promise.all([
        invalidatePattern(JOB_CACHE_PATTERN),
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
    ]);
    return job;
};

const reportJob = async (jobId, userId, reason) => {
    if (!reason) throw Object.assign(new Error('Report reason is required'), { statusCode: 400 });

    const job = await Job.findById(jobId).select('_id');
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });

    const updated = await Job.findOneAndUpdate(
        { _id: jobId, 'reports.reportedBy': { $ne: userId } },
        { $push: { reports: { reportedBy: userId, reason } } },
        { new: true }
    );
    if (!updated) {
        throw Object.assign(new Error('You have already reported this job'), { statusCode: 400 });
    }

    await invalidatePattern(JOB_CACHE_PATTERN);
};

module.exports = {
    getAllJobs, getJobById, createJob, updateJob,
    deleteJob, getMyJobs, updateJobStatus, duplicateJob, reportJob,
};
