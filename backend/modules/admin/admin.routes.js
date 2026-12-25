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

/**
 * @swagger
 * /api/admin/sub-admins:
 *   get:
 *     summary: List all college sub-admin accounts with aggregated activity counts
 *     tags: [Admin]
 *     responses:
 *       200: { description: Paginated list of college sub-admins }
 * /api/admin/sub-admins/{id}/activity:
 *   get:
 *     summary: Get paginated audit log entries for a sub-admin (preserved even after deletion)
 *     tags: [Admin]
 *     responses:
 *       200: { description: Paginated sub-admin activity logs }
 * /api/admin/sub-admins/{id}/toggle-suspend:
 *   put:
 *     summary: Suspend or reactivate a college sub-admin account
 *     tags: [Admin]
 *     responses:
 *       200: { description: Sub-admin suspension status toggled }
 * /api/admin/sub-admins/{id}:
 *   delete:
 *     summary: Delete a college sub-admin account while preserving historical audit logs
 *     tags: [Admin]
 *     responses:
 *       200: { description: Sub-admin deleted }
 * /api/admin/activity-logs:
 *   get:
 *     summary: Query platform-wide audit logs filterable by role, college, actor, action, date range, and search
 *     tags: [Admin]
 *     responses:
 *       200: { description: Paginated audit logs }
 * /api/admin/colleges/{collegeId}/sub-admin:
 *   post:
 *     summary: Issue a fresh sub-admin account for a college without an existing sub-admin
 *     tags: [Admin]
 *     responses:
 *       201: { description: Sub-admin created and onboarding email queued }
 *       409: { description: College already has a sub-admin account }
 */
// Sub-admin oversight & activity logs
router.get('/sub-admins', adminController.getSubAdmins);
router.get('/sub-admins/:id/activity', adminController.getSubAdminActivity);
router.put('/sub-admins/:id/toggle-suspend', adminController.toggleSubAdminSuspend);
router.delete('/sub-admins/:id', adminController.deleteSubAdmin);
router.get('/activity-logs', adminController.getActivityLogs);
router.post('/colleges/:collegeId/sub-admin', validate.validateIssueSubAdmin, adminController.issueCollegeSubAdmin);

module.exports = router;
