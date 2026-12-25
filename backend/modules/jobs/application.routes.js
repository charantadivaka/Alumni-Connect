'use strict';

const express = require('express');
const router = express.Router();
const applicationController = require('./application.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

router.use(protect);

// Student routes
router.post('/apply', roleCheck(['student']), validate.validateApplyJob, applicationController.applyForJob);
router.get('/my', roleCheck(['student']), applicationController.getMyApplications);
router.put('/:id/withdraw', roleCheck(['student']), applicationController.withdrawApplication);

// Alumni / Admin routes
router.get('/alumni-all', roleCheck(['alumni']), applicationController.getAlumniApplications);
router.get('/job/:jobId', roleCheck(['alumni', 'admin']), applicationController.getJobApplications);
router.get('/:id/cv', roleCheck(['student', 'alumni', 'admin']), applicationController.getApplicationCv);
router.put('/:id/stage', roleCheck(['alumni']), applicationController.updateApplicationStage);

module.exports = router;
