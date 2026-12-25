'use strict';

const express = require('express');
const router = express.Router();
const interviewController = require('./interview.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

router.use(protect);

router.post('/', roleCheck(['student']), validate.validateBookInterview, interviewController.bookInterview);
router.get('/my', interviewController.getMyInterviews);
router.put('/:id/respond', roleCheck(['alumni']), validate.validateRespondInterview, interviewController.respondInterview);
router.put('/:id/feedback', roleCheck(['alumni']), validate.validateInterviewFeedback, interviewController.submitFeedback);

module.exports = router;
