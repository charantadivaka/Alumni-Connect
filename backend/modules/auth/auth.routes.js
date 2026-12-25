'use strict';

const express = require('express');
const router = express.Router();
const authController = require('./auth.controller');
const { protect } = require('../../middleware/authMiddleware');
const { createAuthLimiter } = require('../../shared/middleware/rateLimiter');
const validate = require('../../middleware/validate');

const authLimiter = createAuthLimiter();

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
// Public credential / OTP / reset routes protected by brute-force rate limiter (10 req/min)
router.post('/register', authLimiter, validate.validateSendOtp, authController.register); // Legacy
router.post('/send-otp', authLimiter, validate.validateSendOtp, authController.sendOtp);
router.post('/verify-otp', authLimiter, validate.validateVerifyOtp, authController.verifyOtp);
router.post('/resend-otp', authLimiter, validate.validateResendOtp, authController.resendOtp);
router.post('/login', authLimiter, validate.validateLogin, authController.login);
router.post('/verify-2fa-login', authLimiter, validate.validateVerifyOtp, authController.verify2FALogin);
router.post('/forgot-password', authLimiter, validate.validateForgotPassword, authController.forgotPassword);
router.post('/reset-password', authLimiter, validate.validateResetPassword, authController.resetPassword);
router.post('/admin/login', authLimiter, validate.validateAdminLogin, authController.adminLogin);
/**
 * @swagger
 * /api/auth/college-admin/login:
 *   post:
 *     summary: Authenticate a college sub-admin using their unique College ID and password
 *     tags: [Auth]
 *     responses:
 *       200: { description: College admin login successful or 2FA challenge required }
 *       401: { description: Invalid College ID or password }
 *       403: { description: Sub-admin account suspended }
 */
router.post('/college-admin/login', authLimiter, validate.validateCollegeAdminLogin, authController.collegeAdminLogin);

// Session lifecycle routes (governed by globalLimiter, not the 10/min login brute-force cap)
router.get('/csrf-token', authController.getCsrfToken);
router.get('/socket-token', protect, authController.getSocketToken);
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);
router.get('/me', protect, authController.getMe);          // session check

// Protected routes
router.put('/change-password', protect, validate.validateChangePassword, authController.changePassword);
router.post('/toggle-2fa', protect, validate.validateToggle2FA, authController.toggle2FA);

module.exports = router;
