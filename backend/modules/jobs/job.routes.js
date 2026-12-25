'use strict';

const express = require('express');
const router = express.Router();
const jobController = require('./job.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');
const { cacheMiddleware } = require('../../config/redis');

/**
 * @swagger
 * tags:
 *   name: Jobs
 *   description: Job board postings and management
 * /api/jobs:
 *   get:
 *     summary: List active jobs with search, filter, and bounded pagination
 *     tags: [Jobs]
 *     responses:
 *       200: { description: Paginated jobs list }
 *   post:
 *     summary: Create a job posting (Alumni/Admin only)
 *     tags: [Jobs]
 *     responses:
 *       201: { description: Job created }
 * /api/jobs/{id}:
 *   get:
 *     summary: Get a single active job by ID
 *     tags: [Jobs]
 *   put:
 *     summary: Update an existing job posting (Owner/Admin)
 *     tags: [Jobs]
 *   delete:
 *     summary: Delete a job posting (Owner/Admin)
 *     tags: [Jobs]
 */
// Public endpoints (if caching, adjust accordingly)
router.get('/', cacheMiddleware(300), jobController.getJobs);
router.get('/:id', jobController.getJobById);

// Protected endpoints
router.use(protect);

router.post('/', roleCheck(['alumni', 'admin']), validate.validateCreateJob, jobController.createJob);
router.get('/my/posts', roleCheck(['alumni']), jobController.getMyJobs);
router.put('/:id', roleCheck(['alumni', 'admin']), validate.validateUpdateJob, jobController.updateJob);
router.delete('/:id', roleCheck(['alumni', 'admin']), jobController.deleteJob);
router.patch('/:id/status', roleCheck(['alumni', 'admin']), validate.validateUpdateJobStatus, jobController.updateJobStatus);
router.post('/:id/duplicate', roleCheck(['alumni', 'admin']), jobController.duplicateJob);
router.post('/:id/report', validate.validateReportJob, jobController.reportJob);

module.exports = router;
