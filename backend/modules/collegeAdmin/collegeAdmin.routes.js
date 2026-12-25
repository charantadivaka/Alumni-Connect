'use strict';

const express = require('express');
const router = express.Router();
const collegeAdminController = require('./collegeAdmin.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

router.use(protect);
router.use(roleCheck(['college_admin']));

router.get('/dashboard', collegeAdminController.getDashboard);
router.get('/verifications', collegeAdminController.getVerificationQueue);
router.get('/users', collegeAdminController.getCollegeUsers);
router.get('/users/:id/id-proof', collegeAdminController.getUserIdProof);
router.put('/users/:id/verify', validate.validateVerifyMember, collegeAdminController.verifyMember);
router.put('/users/:id/suspend', validate.validateSuspendMember, collegeAdminController.toggleSuspendMember);
router.get('/activity', collegeAdminController.getMyActivity);

module.exports = router;
