'use strict';

const express = require('express');
const router = express.Router();
const collegeController = require('./college.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

// Public endpoints
router.get('/', collegeController.getColleges);
router.post('/validate', collegeController.validateRollNumber);
router.get('/fee-status', collegeController.getCollegeFeeStatus);

// Admin endpoints
router.use(protect);
router.use(roleCheck(['admin']));
router.get('/admin', collegeController.getAllCollegesAdmin);
router.post('/admin', validate.validateCreateCollege, collegeController.createCollege);
router.get('/admin/:id/details', collegeController.getCollegeDetails);
router.put('/admin/:id/renew', validate.validateRenewSubscription, collegeController.renewSubscription);
router.put('/admin/:id', validate.validateUpdateCollege, collegeController.updateCollege);
router.delete('/admin/:id', collegeController.deleteCollege);

module.exports = router;
