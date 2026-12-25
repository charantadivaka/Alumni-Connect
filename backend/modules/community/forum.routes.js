'use strict';

const express = require('express');
const router = express.Router();
const forumController = require('./forum.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

router.use(protect);
router.use(roleCheck(['student', 'alumni', 'admin']));

router.get('/', forumController.getThreads);
router.get('/:id', forumController.getThreadById);

router.post('/', validate.validateCreateThread, forumController.createThread);
router.put('/:id', validate.validateEditThread, forumController.editThread);
router.delete('/:id', forumController.deleteThread);

router.post('/:id/reply', validate.validateReply, forumController.addReply);
router.put('/:id/reply/:replyId', validate.validateReply, forumController.editReply);
router.delete('/:id/reply/:replyId', forumController.deleteReply);
router.put('/:id/reply/:replyId/accept', forumController.acceptReply);

router.put('/:id/upvote', forumController.upvoteThread);
router.post('/:id/follow', forumController.toggleFollow);
router.post('/:id/report', validate.validateForumReport, forumController.reportContent);

module.exports = router;
