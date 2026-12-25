'use strict';

const express = require('express');
const router = express.Router();
const paymentController = require('./payment.controller');
const validate = require('../../middleware/validate');
const { createPaymentLimiter } = require('../../shared/middleware/rateLimiter');

const paymentLimiter = createPaymentLimiter();

router.post('/create-order', paymentLimiter, paymentController.createOrder);
router.post('/verify', validate.validateVerifyPayment, paymentController.verifyPayment);
// Note: POST /api/payments/webhook is mounted directly in server.js before express.json() for raw body HMAC verification

module.exports = router;
