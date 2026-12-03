'use strict';

const express = require('express');
const router = express.Router();
const authController = require('./auth.controller');
const { protect } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

// Public routes
router.post('/register', validate.validateSendOtp, authController.register); // Legacy
router.post('/send-otp', validate.validateSendOtp, authController.sendOtp);
router.post('/verify-otp', validate.validateVerifyOtp, authController.verifyOtp);
router.post('/resend-otp', validate.validateResendOtp, authController.resendOtp);
router.post('/login', validate.validateLogin, authController.login);
router.post('/verify-2fa-login', validate.validateVerifyOtp, authController.verify2FALogin);
router.post('/forgot-password', validate.validateForgotPassword, authController.forgotPassword);
router.post('/reset-password', validate.validateResetPassword, authController.resetPassword);
router.post('/admin/login', validate.validateAdminLogin, authController.adminLogin);
router.post('/logout', authController.logout);
router.get('/me', protect, authController.getMe);          // session check

// Protected routes
router.put('/change-password', protect, validate.validateChangePassword, authController.changePassword);
router.post('/toggle-2fa', protect, validate.validateToggle2FA, authController.toggle2FA);

module.exports = router;
