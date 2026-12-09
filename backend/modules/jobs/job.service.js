'use strict';

/**
 * Job Service
 * ────────────
 * Business logic for job listings and operations.
 * Extracted from jobController.js.
 */

const Job = require('../../models/Job');
const JobApplication = require('../../models/JobApplication');
const { invalidatePattern } = require('../../config/redis');
const { escapeRegex }       = require('../../shared/utils/escapeRegex');
const { getEsClient }       = require('../../config/elasticsearch');
const { syncToElasticsearch } = require('../../shared/services/searchSync');
const { parsePagination }     = require('../../shared/utils/pagination');

const JOB_CACHE_PATTERN = '__express__:*:/api/jobs*';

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

/**
 * Fetch paginated list of active jobs.
 * Uses Elasticsearch for text search (fast, fuzzy), falls back to MongoDB regex if ES errors.
 */
const getAllJobs = async (query) => {
    const { page, limit, skip } = parsePagination(query, 50, 100);

    const filter = buildJobFilter(query);
    const esClient = getEsClient();

    // Override text-search part with ES results if ES is available
    if (query.search && esClient) {
        let jobIds = null;
        try {
            const { hits } = await esClient.search({
                index: 'jobs',
                body: {
                    query: {
                        bool: {
                            must: [
                                { match: { status: 'Active' } },
                                {
                                    multi_match: {
                                        query: query.search,
                                        fields: ['title^3', 'company^2', 'location', 'description'],
                                        fuzziness: 'AUTO',
                                        operator: 'or'
                                    }
                                }
                            ]
                        }
                    },
                    _source: false,
                    size: 500
                }
            });
            jobIds = hits.hits.map(h => h._id);
        } catch (err) {
            try { require('../../config/metrics').recordEsFallback('jobs_search'); } catch (_) {}
            console.error('[Elasticsearch] Job search failed, falling back to MongoDB regex:', err.message);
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

/** Fetch a single active job by ID (hides moderation reports). */
const getJobById = async (id) => {
    const job = await Job.findOne({ _id: id, status: 'Active' })
        .select('-reports')
        .populate('postedBy', 'name company designation profilePicture linkedin');
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });
    return job;
};

/**
 * Create a new job posting.
 * Enforces that alumni can only post for their own company.
 */
const createJob = async (data, user) => {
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
    const job = await Job.create({ ...safeData, postedBy: user._id });
    await invalidatePattern(JOB_CACHE_PATTERN);
    return job;
};

/** Update an existing job — only the owner or admin can update. */
const updateJob = async (jobId, data, user) => {
    const job = await Job.findById(jobId);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });

    // Allow admin to edit any job (e.g. for moderation); otherwise only owner can update
    if (job.postedBy.toString() !== user._id.toString() && user.role !== 'admin') {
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
        }).catch(() => {});
    }
    await invalidatePattern(JOB_CACHE_PATTERN);
    return updated;
};

/** Delete a job — owner or admin only. */
const deleteJob = async (jobId, user) => {
    const job = await Job.findById(jobId);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });

    const isOwner = job.postedBy.toString() === user._id.toString();
    if (!isOwner && user.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    await job.deleteOne();
    await invalidatePattern(JOB_CACHE_PATTERN);
};

/** Get jobs posted by the current user with application counts. */
const getMyJobs = async (userId) => {
    const myJobs = await Job.find({ postedBy: userId }).lean().sort({ createdAt: -1 });
    const jobIds = myJobs.map(j => j._id);
    
    const counts = await JobApplication.aggregate([
        { $match: { job: { $in: jobIds } } },
        { $group: { _id: '$job', count: { $sum: 1 } } }
    ]);
    
    const countMap = counts.reduce((acc, curr) => ({ ...acc, [curr._id]: curr.count }), {});
    
    return myJobs.map(j => ({
        ...j,
        applicationCount: countMap[j._id] || 0
    }));
};

/** Duplicate an existing job. */
const duplicateJob = async (jobId, userId) => {
    const original = await Job.findById(jobId).lean();
    if (!original) throw Object.assign(new Error('Job not found'), { statusCode: 404 });
    if (original.postedBy.toString() !== userId.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    delete original._id;
    delete original.createdAt;
    delete original.updatedAt;
    delete original.__v;
    
    original.title = `${original.title} (Copy)`;
    original.status = 'Paused'; // Default duplicated jobs to Paused so they aren't immediately live

    const duplicated = await Job.create(original);
    await invalidatePattern(JOB_CACHE_PATTERN);
    return duplicated;
};

/** Update a job's status. */
const updateJobStatus = async (jobId, userId, newStatus) => {
    const validStatuses = ['Active', 'Paused', 'Closed', 'Scheduled'];
    if (!validStatuses.includes(newStatus)) {
        throw Object.assign(new Error('Invalid status'), { statusCode: 400 });
    }

    const job = await Job.findById(jobId);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });

    if (job.postedBy.toString() !== userId.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    job.status = newStatus;
    await job.save();
    await invalidatePattern(JOB_CACHE_PATTERN);
    return job;
};

const reportJob = async (jobId, userId, reason) => {
    if (!reason) throw Object.assign(new Error('Report reason is required'), { statusCode: 400 });

    const job = await Job.findById(jobId);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });

    const alreadyReported = job.reports.some(r => r.reportedBy.toString() === userId.toString());
    if (alreadyReported) {
        throw Object.assign(new Error('You have already reported this job'), { statusCode: 400 });
    }

    job.reports.push({ reportedBy: userId, reason });
    await job.save();
    await invalidatePattern(JOB_CACHE_PATTERN);
};

module.exports = {
    getAllJobs, getJobById, createJob, updateJob,
    deleteJob, getMyJobs, updateJobStatus, duplicateJob, reportJob,
};
