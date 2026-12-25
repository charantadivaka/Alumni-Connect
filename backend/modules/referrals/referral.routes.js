'use strict';

const express = require('express');
const router = express.Router();
const referralController = require('./referral.controller');
const { protect, roleCheck } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

router.use(protect);

router.post('/', roleCheck(['student']), validate.validateRequestReferral, referralController.requestReferral);
router.get('/my', referralController.getMyReferrals);
router.put('/:id/respond', roleCheck(['alumni']), validate.validateRespondReferral, referralController.respondReferral);

module.exports = router;
