'use strict';

const express = require('express');
const router = express.Router();
const collegeAdminController = require('./collegeAdmin.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

router.use(protect);
router.use(roleCheck(['college_admin']));

/**
 * @swagger
 * tags:
 *   name: CollegeAdmin
 *   description: College-scoped verification, member management, and activity endpoints for college_admin accounts
 */

/**
 * @swagger
 * /api/college-admin/dashboard:
 *   get:
 *     summary: Get assigned college details, verification counts, and recent sub-admin activity
 *     tags: [CollegeAdmin]
 *     responses:
 *       200: { description: Dashboard summary returned }
 *       403: { description: Forbidden — requires college_admin role }
 * /api/college-admin/verifications:
 *   get:
 *     summary: List students and/or alumni of the sub-admin's college by verification status
 *     tags: [CollegeAdmin]
 *     responses:
 *       200: { description: Paginated verification queue }
 * /api/college-admin/users:
 *   get:
 *     summary: List all students and alumni belonging to the sub-admin's college
 *     tags: [CollegeAdmin]
 *     responses:
 *       200: { description: Paginated member directory }
 * /api/college-admin/users/{id}/id-proof:
 *   get:
 *     summary: Fetch ID proof for a college member and record VIEW_ID_PROOF audit event
 *     tags: [CollegeAdmin]
 *     responses:
 *       200: { description: ID proof returned }
 *       403: { description: Cross-college or non-member access denied }
 * /api/college-admin/users/{id}/verify:
 *   put:
 *     summary: Verify or reject a student or alumni belonging to the sub-admin's college
 *     tags: [CollegeAdmin]
 *     responses:
 *       200: { description: Verification status updated }
 * /api/college-admin/users/{id}/suspend:
 *   put:
 *     summary: Suspend or unsuspend a student or alumni belonging to the sub-admin's college
 *     tags: [CollegeAdmin]
 *     responses:
 *       200: { description: Suspension status toggled }
 * /api/college-admin/activity:
 *   get:
 *     summary: Get paginated audit log of actions performed by the current sub-admin
 *     tags: [CollegeAdmin]
 *     responses:
 *       200: { description: Paginated activity history }
 */
router.get('/dashboard', collegeAdminController.getDashboard);
router.get('/verifications', collegeAdminController.getVerificationQueue);
router.get('/users', collegeAdminController.getCollegeUsers);
router.get('/users/:id/id-proof', collegeAdminController.getUserIdProof);
router.put('/users/:id/verify', validate.validateVerifyMember, collegeAdminController.verifyMember);
router.put('/users/:id/suspend', validate.validateSuspendMember, collegeAdminController.toggleSuspendMember);
router.get('/activity', collegeAdminController.getMyActivity);

module.exports = router;
