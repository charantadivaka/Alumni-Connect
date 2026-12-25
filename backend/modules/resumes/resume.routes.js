'use strict';

const express = require('express');
const router = express.Router();
const resumeController = require('./resume.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

router.use(protect);

router.get('/upload-signature', roleCheck(['student']), resumeController.getUploadSignature);
router.post('/', roleCheck(['student']), validate.validateUploadResume, resumeController.uploadResume);
router.get('/my', roleCheck(['student']), resumeController.getMyResumes);
router.get('/:id', roleCheck(['student', 'admin']), resumeController.getResumeById);
router.put('/:id/default', roleCheck(['student']), resumeController.setDefault);
router.delete('/:id', roleCheck(['student']), resumeController.deleteResume);

module.exports = router;
