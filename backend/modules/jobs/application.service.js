'use strict';

/**
 * Application Service
 * ────────────────────
 * Business logic for job applications (apply, review, stage update, withdraw).
 * Extracted from applicationController.js.
 */

const JobApplication = require('../../models/JobApplication');
const Job = require('../../models/Job');
const Resume = require('../../models/Resume');
const { sendJobApplicationEmail } = require('../../utils/emailService');
const { parsePagination } = require('../../shared/utils/pagination');
const { RESUME_MIMES, validateOptionalAsset } = require('../../shared/utils/fileValidation');

const MAX_CV_BYTES = Math.floor(3.5 * 1024 * 1024);
const VALID_STAGES = ['Applied', 'Under Review', 'Interview', 'Offer', 'Rejected'];

/**
 * Apply for a job.
 * Validates job existence, activity, deadline, CV file, resume ownership, and no-duplicate application.
 * Returns { application, job } so the caller can trigger notifications.
 */
const applyForJob = async (data, applicantUser) => {
    const {
        jobId, resumeId, coverNote,
        rollNo, name, branch, email, mobileNo, cgpa, majorProjects, cvFile, cvFileName,
    } = data;

    if (cvFile) {
        validateOptionalAsset(cvFile, {
            allowedMimes: RESUME_MIMES,
            maxBytes: MAX_CV_BYTES,
            label: 'CV',
        });
    }

    const job = await Job.findById(jobId).populate('postedBy', 'name email');
    if (!job || job.status !== 'Active') {
        throw Object.assign(new Error('Job not found or closed'), { statusCode: 404 });
    }
    if (job.deadline && new Date(job.deadline).getTime() < Date.now()) {
        throw Object.assign(new Error('Application deadline for this job has passed.'), { statusCode: 400 });
    }

    if (resumeId) {
        const resume = await Resume.findById(resumeId).select('student');
        if (!resume || resume.student.toString() !== applicantUser._id.toString()) {
            throw Object.assign(new Error('Invalid resume selected'), { statusCode: 403 });
        }
    }

    const existing = await JobApplication.findOne({ job: jobId, applicant: applicantUser._id });
    if (existing) {
        throw Object.assign(new Error('Already applied to this job'), { statusCode: 400 });
    }

    const application = await JobApplication.create({
        job:      jobId,
        applicant: applicantUser._id,
        resume:   resumeId || undefined,
        coverNote: coverNote || '',
        rollNo:   rollNo    || '',
        name:     name      || '',
        branch:   branch    || '',
        email:    email     || '',
        mobileNo: mobileNo  || '',
        cgpa:     cgpa !== undefined && cgpa !== null ? String(cgpa) : '',
        majorProjects: majorProjects || '',
        cvFile:      cvFile      || '',
        cvFileName:  cvFileName  || '',
        stageHistory: [{ stage: 'Applied' }],
    });

    if (job.postedBy?.email) {
        sendJobApplicationEmail(
            job.postedBy.email,
            job.postedBy.name || 'Alumni',
            applicantUser.name || name || 'A student',
            job.title
        ).catch(() => {});
    }

    return { application, job };
};

/** Get applications submitted by the current user (bounded pagination). */
const getMyApplications = async (userId, query = {}) => {
    const { page, limit, skip } = parsePagination(query, 50, 100);
    const filter = { applicant: userId };

    const [total, applications] = await Promise.all([
        JobApplication.countDocuments(filter),
        JobApplication.find(filter)
            .populate('job', 'title company location jobType status postedBy')
            .populate('resume', 'name')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit),
    ]);

    if (query && (query.page !== undefined || query.limit !== undefined)) {
        return { applications, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
    }
    return applications;
};

/** Get applications for a specific job (job owner alumni or admin, bounded pagination). */
const getJobApplications = async (jobId, requestingUser, query = {}) => {
    const job = await Job.findById(jobId);
    if (!job) throw Object.assign(new Error('Job not found'), { statusCode: 404 });

    if (job.postedBy?.toString() !== requestingUser._id.toString() && requestingUser.role !== 'admin') {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    const { page, limit, skip } = parsePagination(query, 50, 100);
    const filter = { job: jobId, isWithdrawn: false };

    const [total, applications] = await Promise.all([
        JobApplication.countDocuments(filter),
        JobApplication.find(filter)
            .populate('applicant', 'name email profilePicture department skills careerInterests')
            .populate('resume', 'name fileData')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit),
    ]);

    if (query && (query.page !== undefined || query.limit !== undefined)) {
        return { applications, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
    }
    return applications;
};

/** Get applications for jobs posted by the current alumni (bounded pagination). */
const getAlumniApplications = async (alumniId, query = {}) => {
    const jobs   = await Job.find({ postedBy: alumniId }).select('_id');
    const jobIds = jobs.map(j => j._id);
    const { page, limit, skip } = parsePagination(query, 50, 100);
    const filter = { job: { $in: jobIds }, isWithdrawn: false };

    const [total, applications] = await Promise.all([
        JobApplication.countDocuments(filter),
        JobApplication.find(filter)
            .populate('job',       'title company location jobType')
            .populate('applicant', 'name email profilePicture department skills careerInterests')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit),
    ]);

    if (query && (query.page !== undefined || query.limit !== undefined)) {
        return { applications, page, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
    }
    return applications;
};

/**
 * Update application stage.
 * Returns { application, applicantId } so the caller can notify the student.
 */
const updateApplicationStage = async (applicationId, stage, note, alumniUser) => {
    if (!VALID_STAGES.includes(stage)) {
        throw Object.assign(new Error('Invalid stage'), { statusCode: 400 });
    }

    const app = await JobApplication.findById(applicationId).populate('job', 'title postedBy');
    if (!app) throw Object.assign(new Error('Application not found'), { statusCode: 404 });

    if (app.job?.postedBy?.toString() !== alumniUser._id.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    if (app.isWithdrawn) {
        throw Object.assign(new Error('Cannot update a withdrawn application'), { statusCode: 400 });
    }

    app.stage = stage;
    app.stageHistory.push({ stage, note: note || '' });
    await app.save();

    return { application: app, jobTitle: app.job.title, applicantId: app.applicant };
};

/** Withdraw an application (student only). */
const withdrawApplication = async (applicationId, studentId) => {
    const app = await JobApplication.findById(applicationId);
    if (!app) throw Object.assign(new Error('Application not found'), { statusCode: 404 });

    if (app.applicant.toString() !== studentId.toString()) {
        throw Object.assign(new Error('Not authorized'), { statusCode: 403 });
    }

    app.isWithdrawn = true;
    await app.save();
};

module.exports = {
    applyForJob,
    getMyApplications,
    getJobApplications,
    getAlumniApplications,
    updateApplicationStage,
    withdrawApplication,
};
