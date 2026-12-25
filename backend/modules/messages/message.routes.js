'use strict';

const express = require('express');
const router = express.Router();
const messageController = require('./message.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

router.use(protect);
router.use(roleCheck(['student', 'alumni', 'admin']));

router.get('/threads', messageController.getThreads);
router.get('/:userId', messageController.getConversation);
router.post('/', validate.validateSaveMessage, messageController.saveMessage);
router.put('/:userId/read', messageController.markRead);

// New Features
router.put('/:id', validate.validateEditMessage, messageController.editMessage);
router.delete('/:id', messageController.deleteMessage);
router.delete('/conversation/:userId', messageController.deleteConversation);
router.post('/block/:userId', messageController.blockUser);
router.post('/report/:userId', validate.validateReportUser, messageController.reportUser);

module.exports = router;
