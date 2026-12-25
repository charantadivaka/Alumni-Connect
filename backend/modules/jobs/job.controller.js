'use strict';

const jwt = require('jsonwebtoken');
const jobService = require('./job.service');
const User = require('../../models/User');
const { jwt: jwtConfig } = require('../../shared/config');
const { sendSuccess } = require('../../shared/utils/response');

const resolveOptionalUser = async (req) => {
    if (req.user) return req.user;
    try {
        let token;
        if (req.headers?.authorization?.startsWith('Bearer ')) {
            token = req.headers.authorization.split(' ')[1];
        } else if (req.cookies?.jwt) {
            token = req.cookies.jwt;
        }
        if (!token) return null;
        const decoded = jwt.verify(token, jwtConfig.secret);
        if (decoded.purpose === 'socket') return null;

        const user = await User.findById(decoded.id)
            .select('_id role college isSuspended passwordChangedAt')
            .lean();
        if (!user || user.isSuspended) return null;

        if (user.passwordChangedAt && decoded.iat) {
            const changedAtSec = Math.floor(new Date(user.passwordChangedAt).getTime() / 1000);
            if (decoded.iat < changedAtSec) return null;
        }

        return user;
    } catch {
        return null;
    }
};

const getJobs = async (req, res, next) => {
    try {
        const optionalUser = await resolveOptionalUser(req);
        const result = await jobService.getAllJobs(req.query, optionalUser);
        sendSuccess(res, result);
    } catch (err) {
        next(err);
    }
};

const getJobById = async (req, res, next) => {
    try {
        const optionalUser = await resolveOptionalUser(req);
        const job = await jobService.getJobById(req.params.id, optionalUser);
        sendSuccess(res, job);
    } catch (err) {
        next(err);
    }
};

const createJob = async (req, res, next) => {
    try {
        const job = await jobService.createJob(req.body, req.user);
        sendSuccess(res, job, 'Job created successfully', 201);
    } catch (err) {
        next(err);
    }
};

const updateJob = async (req, res, next) => {
    try {
        const job = await jobService.updateJob(req.params.id, req.body, req.user);
        sendSuccess(res, job, 'Job updated successfully');
    } catch (err) {
        next(err);
    }
};

const deleteJob = async (req, res, next) => {
    try {
        await jobService.deleteJob(req.params.id, req.user);
        sendSuccess(res, null, 'Job deleted successfully');
    } catch (err) {
        next(err);
    }
};

const getMyJobs = async (req, res, next) => {
    try {
        const jobs = await jobService.getMyJobs(req.user._id, req.query);
        sendSuccess(res, jobs);
    } catch (err) {
        next(err);
    }
};

const updateJobStatus = async (req, res, next) => {
    try {
        const { status } = req.body;
        const job = await jobService.updateJobStatus(req.params.id, req.user, status);
        sendSuccess(res, job, `Job status updated to ${job.status}`);
    } catch (err) {
        next(err);
    }
};

const duplicateJob = async (req, res, next) => {
    try {
        const job = await jobService.duplicateJob(req.params.id, req.user);
        sendSuccess(res, job, 'Job duplicated successfully', 201);
    } catch (err) {
        next(err);
    }
};

const reportJob = async (req, res, next) => {
    try {
        const { reason } = req.body;
        await jobService.reportJob(req.params.id, req.user._id, reason);
        sendSuccess(res, null, 'Job reported to admins');
    } catch (err) {
        next(err);
    }
};

module.exports = {
    getJobs, getJobById, createJob, updateJob,
    deleteJob, getMyJobs, updateJobStatus, duplicateJob, reportJob
};
