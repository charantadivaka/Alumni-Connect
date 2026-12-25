'use strict';

const express = require('express');
const router = express.Router();
const mentorshipController = require('./mentorship.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

router.use(protect);

/**
 * @swagger
 * tags:
 *   name: Mentorship
 *   description: Mentorship session booking, approval, completion, and feedback
 * /api/mentorship:
 *   post:
 *     summary: Request a mentorship session (Student only, optional atomic slot booking)
 *     tags: [Mentorship]
 * /api/mentorship/my:
 *   get:
 *     summary: Get mentorship sessions for the logged-in student or alumni
 *     tags: [Mentorship]
 * /api/mentorship/{id}/respond:
 *   put:
 *     summary: Accept or reject a pending mentorship request (Alumni only)
 *     tags: [Mentorship]
 * /api/mentorship/{id}/complete:
 *   put:
 *     summary: Mark an accepted mentorship session as completed (Alumni only)
 *     tags: [Mentorship]
 */
router.post('/', roleCheck(['student']), validate.validateRequestSession, mentorshipController.requestSession);
router.get('/my', mentorshipController.getMySessions);
router.put('/:id/respond', roleCheck(['alumni']), validate.validateRespondSession, mentorshipController.respondToSession);
router.put('/:id/complete', roleCheck(['alumni']), mentorshipController.completeSession);
router.put('/:id/feedback', roleCheck(['student']), validate.validateMentorshipFeedback, mentorshipController.submitFeedback);

module.exports = router;
