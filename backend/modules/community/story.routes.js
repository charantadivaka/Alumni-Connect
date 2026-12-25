'use strict';

const express = require('express');
const router = express.Router();
const storyController = require('./story.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

router.use(protect);
router.use(roleCheck(['student', 'alumni', 'admin']));

router.get('/', storyController.getStories);

router.get('/my', roleCheck(['alumni', 'admin', 'student']), storyController.getMyStories);
router.post('/', roleCheck(['alumni', 'admin', 'student']), validate.validateCreateStory, storyController.createStory);
router.put('/:id/like', storyController.likeStory);
router.delete('/:id', roleCheck(['alumni', 'admin', 'student']), storyController.deleteStory);

module.exports = router;
