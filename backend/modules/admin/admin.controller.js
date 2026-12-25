'use strict';

const adminService = require('./admin.service');
const { sendSuccess } = require('../../shared/utils/response');

const getAllUsers = async (req, res, next) => {
    try {
        const users = await adminService.getAllUsers(req.query);
        sendSuccess(res, users);
    } catch (err) {
        next(err);
    }
};

const getVerificationQueue = async (req, res, next) => {
    try {
        const queue = await adminService.getVerificationQueue(req.query);
        sendSuccess(res, queue);
    } catch (err) {
        next(err);
    }
};

const getUserIdProof = async (req, res, next) => {
    try {
        const data = await adminService.getUserIdProof(req.params.id);
        sendSuccess(res, data);
    } catch (err) {
        next(err);
    }
};

const verifyAlumni = async (req, res, next) => {
    try {
        const { status } = req.body;
        const user = await adminService.verifyAlumni(req.params.id, status, req.user, req.ip);
        sendSuccess(res, user, `Alumni status updated to ${status}`);
    } catch (err) {
        next(err);
    }
};

const toggleSuspend = async (req, res, next) => {
    try {
        const user = await adminService.toggleSuspend(req.params.id, req.user, req.ip);
        sendSuccess(res, user, `User ${user.isSuspended ? 'suspended' : 'unsuspended'} successfully`);
    } catch (err) {
        next(err);
    }
};

const getAnalytics = async (req, res, next) => {
    try {
        const stats = await adminService.getAnalytics();
        sendSuccess(res, stats);
    } catch (err) {
        next(err);
    }
};

const getAnalyticsCharts = async (req, res, next) => {
    try {
        const charts = await adminService.getAnalyticsCharts();
        sendSuccess(res, charts);
    } catch (err) {
        next(err);
    }
};

const getReportedJobs = async (req, res, next) => {
    try {
        const jobs = await adminService.getReportedJobs(req.query);
        sendSuccess(res, jobs);
    } catch (err) {
        next(err);
    }
};

const getReportedEvents = async (req, res, next) => {
    try {
        const events = await adminService.getReportedEvents(req.query);
        sendSuccess(res, events);
    } catch (err) {
        next(err);
    }
};

const getReportedForums = async (req, res, next) => {
    try {
        const forums = await adminService.getReportedForums(req.query);
        sendSuccess(res, forums);
    } catch (err) {
        next(err);
    }
};

const getReportedUsers = async (req, res, next) => {
    try {
        const users = await adminService.getReportedUsers(req.query);
        sendSuccess(res, users);
    } catch (err) {
        next(err);
    }
};

const getUserGrowth = async (req, res, next) => {
    try {
        const { days } = req.query;
        const growth = await adminService.getUserGrowth(days);
        sendSuccess(res, growth);
    } catch (err) {
        next(err);
    }
};

const resolveReport = async (req, res, next) => {
    try {
        const { type, id, reportId } = req.params;
        const { action } = req.body;
        await adminService.resolveReport(type, id, reportId, action, req.user, req.ip);
        sendSuccess(res, null, `Report resolved with action: ${action}`);
    } catch (err) {
        next(err);
    }
};

const getSubAdmins = async (req, res, next) => {
    try {
        const data = await adminService.getSubAdmins(req.query);
        sendSuccess(res, data);
    } catch (err) {
        next(err);
    }
};

const getSubAdminActivity = async (req, res, next) => {
    try {
        const data = await adminService.getSubAdminActivity(req.params.id, req.query);
        sendSuccess(res, data);
    } catch (err) {
        next(err);
    }
};

const getActivityLogs = async (req, res, next) => {
    try {
        const data = await adminService.getActivityLogs(req.query);
        sendSuccess(res, data);
    } catch (err) {
        next(err);
    }
};

const toggleSubAdminSuspend = async (req, res, next) => {
    try {
        const user = await adminService.toggleSubAdminSuspend(req.params.id, req.user, req.ip);
        sendSuccess(res, user, `Sub-admin ${user.isSuspended ? 'suspended' : 'reactivated'} successfully`);
    } catch (err) {
        next(err);
    }
};

const deleteSubAdmin = async (req, res, next) => {
    try {
        const result = await adminService.deleteSubAdmin(req.params.id, req.user, req.ip);
        sendSuccess(res, result, 'Sub-admin deleted successfully. Historical audit logs preserved.');
    } catch (err) {
        next(err);
    }
};

const issueCollegeSubAdmin = async (req, res, next) => {
    try {
        const result = await adminService.issueCollegeSubAdmin(req.params.collegeId, req.body, req.user, req.ip);
        sendSuccess(res, result, 'Sub-admin account issued and onboarding email queued.', 201);
    } catch (err) {
        next(err);
    }
};

module.exports = {
    getAllUsers,
    getVerificationQueue,
    getUserIdProof,
    verifyAlumni,
    toggleSuspend,
    getAnalytics,
    getAnalyticsCharts,
    getReportedJobs,
    getReportedEvents,
    getReportedForums,
    getReportedUsers,
    getUserGrowth,
    resolveReport,
    getSubAdmins,
    getSubAdminActivity,
    getActivityLogs,
    toggleSubAdminSuspend,
    deleteSubAdmin,
    issueCollegeSubAdmin,
};
