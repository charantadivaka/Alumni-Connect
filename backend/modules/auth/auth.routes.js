'use strict';

const express = require('express');
const router = express.Router();
const authController = require('./auth.controller');
const { protect } = require('../../middleware/authMiddleware');
const validate = require('../../middleware/validate');

/**
 * @swagger
 * tags:
 *   name: Auth
 *   description: Authentication, OTP verification, 2FA, and rotating refresh tokens
 */

/**
 * @swagger
 * /api/auth/send-otp:
 *   post:
 *     summary: Start student/alumni registration by sending a 6-digit email OTP
 *     tags: [Auth]
 *     responses:
 *       200: { description: OTP sent to email }
 *       400: { description: Validation error or duplicate email/roll number }
 * /api/auth/verify-otp:
 *   post:
 *     summary: Verify OTP and create user account with httpOnly JWT + refreshToken cookies
 *     tags: [Auth]
 *     responses:
 *       201: { description: Registration successful }
 * /api/auth/login:
 *   post:
 *     summary: Authenticate user (returns 2FA challenge if enabled)
 *     tags: [Auth]
 *     responses:
 *       200: { description: Login successful or 2FA required }
 *       401: { description: Invalid credentials }
 * /api/auth/refresh:
 *   post:
 *     summary: Rotate refresh token and issue a fresh short-lived access JWT
 *     tags: [Auth]
 *     responses:
 *       200: { description: Session refreshed }
 *       401: { description: Invalid, expired, or reused refresh token }
 * /api/auth/logout:
 *   post:
 *     summary: Revoke refresh token and clear authentication cookies
 *     tags: [Auth]
 *     responses:
 *       200: { description: Logged out }
 * /api/auth/me:
 *   get:
 *     summary: Get currently authenticated user profile and college subscription status
 *     tags: [Auth]
 *     responses:
 *       200: { description: Authenticated user }
 *       401: { description: Not authenticated }
 */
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
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);
router.get('/me', protect, authController.getMe);          // session check

// Protected routes
router.put('/change-password', protect, validate.validateChangePassword, authController.changePassword);
router.post('/toggle-2fa', protect, validate.validateToggle2FA, authController.toggle2FA);

module.exports = router;
