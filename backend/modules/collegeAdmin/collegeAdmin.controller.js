'use strict';

const collegeAdminService = require('./collegeAdmin.service');
const { sendSuccess } = require('../../shared/utils/response');

const getDashboard = async (req, res, next) => {
    try {
        const data = await collegeAdminService.getDashboard(req.user);
        sendSuccess(res, data);
    } catch (err) {
        next(err);
    }
};

const getVerificationQueue = async (req, res, next) => {
    try {
        const data = await collegeAdminService.getVerificationQueue(req.user, req.query);
        sendSuccess(res, data);
    } catch (err) {
        next(err);
    }
};

const getCollegeUsers = async (req, res, next) => {
    try {
        const data = await collegeAdminService.getCollegeUsers(req.user, req.query);
        sendSuccess(res, data);
    } catch (err) {
        next(err);
    }
};

const getUserIdProof = async (req, res, next) => {
    try {
        const data = await collegeAdminService.getUserIdProof(req.user, req.params.id, req.ip);
        sendSuccess(res, data);
    } catch (err) {
        next(err);
    }
};

const verifyMember = async (req, res, next) => {
    try {
        const { status, note } = req.body;
        const user = await collegeAdminService.verifyMember(req.user, req.params.id, status, note, req.ip);
        sendSuccess(res, user, `${user.role === 'student' ? 'Student' : 'Alumni'} status updated to ${status}`);
    } catch (err) {
        next(err);
    }
};

const toggleSuspendMember = async (req, res, next) => {
    try {
        const { note } = req.body || {};
        const user = await collegeAdminService.toggleSuspendMember(req.user, req.params.id, note, req.ip);
        sendSuccess(res, user, `User ${user.isSuspended ? 'suspended' : 'unsuspended'} successfully`);
    } catch (err) {
        next(err);
    }
};

const getMyActivity = async (req, res, next) => {
    try {
        const data = await collegeAdminService.getMyActivity(req.user, req.query);
        sendSuccess(res, data);
    } catch (err) {
        next(err);
    }
};

module.exports = {
    getDashboard,
    getVerificationQueue,
    getCollegeUsers,
    getUserIdProof,
    verifyMember,
    toggleSuspendMember,
    getMyActivity,
};
