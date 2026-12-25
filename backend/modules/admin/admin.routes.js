'use strict';

const express = require('express');
const router = express.Router();
const adminController = require('./admin.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const { cacheMiddleware } = require('../../config/redis');
const validate = require('../../middleware/validate');

router.use(protect);
router.use(roleCheck(['admin']));

router.get('/users', adminController.getAllUsers);
router.get('/verifications', adminController.getVerificationQueue);
router.get('/users/:id/id-proof', adminController.getUserIdProof);
router.put('/users/:id/verify', adminController.verifyAlumni);
router.put('/users/:id/suspend', adminController.toggleSuspend);
router.get('/analytics', cacheMiddleware(600), adminController.getAnalytics);
router.get('/analytics/charts', cacheMiddleware(300), adminController.getAnalyticsCharts);
router.get('/growth', cacheMiddleware(300), adminController.getUserGrowth);
router.get('/reports/jobs', adminController.getReportedJobs);
router.get('/reports/events', adminController.getReportedEvents);
router.get('/reports/forums', adminController.getReportedForums);
router.get('/reports/users', adminController.getReportedUsers);
router.post('/reports/:type/:id/:reportId/resolve', adminController.resolveReport);

// Sub-admin oversight & activity logs
router.get('/sub-admins', adminController.getSubAdmins);
router.get('/sub-admins/:id/activity', adminController.getSubAdminActivity);
router.put('/sub-admins/:id/toggle-suspend', adminController.toggleSubAdminSuspend);
router.delete('/sub-admins/:id', adminController.deleteSubAdmin);
router.get('/activity-logs', adminController.getActivityLogs);
router.post('/colleges/:collegeId/sub-admin', validate.validateIssueSubAdmin, adminController.issueCollegeSubAdmin);

module.exports = router;
