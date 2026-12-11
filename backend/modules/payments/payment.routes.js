'use strict';

const express = require('express');
const router = express.Router();
const paymentController = require('./payment.controller');
const { createPaymentLimiter } = require('../../shared/middleware/rateLimiter');

const paymentLimiter = createPaymentLimiter();

router.post('/create-order', paymentLimiter, paymentController.createOrder);
router.post('/verify', paymentController.verifyPayment);
router.post('/webhook', express.raw({ type: 'application/json' }), paymentController.handleWebhook);

module.exports = router;
