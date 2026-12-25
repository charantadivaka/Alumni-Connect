'use strict';

const authService = require('./auth.service');
const { sendSuccess, sendError } = require('../../shared/utils/response');
const generateToken = require('../../utils/generateToken');
const { jwt: jwtConfig, server: serverConfig } = require('../../shared/config');
const { setCsrfCookie, clearCsrfCookie, CSRF_COOKIE_NAME } = require('../../shared/middleware/csrfProtection');

/** Helper to set short-lived access JWT and rotating refresh token cookies */
const setAuthCookies = (res, accessToken, refreshToken = null) => {
    const cookieOpts = {
        httpOnly: true,
        secure: serverConfig.isProduction,
        sameSite: serverConfig.isProduction ? 'none' : 'strict',
    };

    res.cookie('jwt', accessToken, {
        ...cookieOpts,
        maxAge: jwtConfig.cookieMaxAge,
    });

    if (refreshToken) {
        res.cookie('refreshToken', refreshToken, {
            ...cookieOpts,
            path: '/api/auth',
            maxAge: jwtConfig.refreshCookieMaxAge,
        });
    }

    setCsrfCookie(res);
};

const clearAuthCookies = (res) => {
    const cookieOpts = {
        httpOnly: true,
        secure: serverConfig.isProduction,
        sameSite: serverConfig.isProduction ? 'none' : 'strict',
        expires: new Date(0),
    };
    res.cookie('jwt', '', cookieOpts);
    res.cookie('refreshToken', '', { ...cookieOpts, path: '/api/auth' });
    clearCsrfCookie(res);
};

/** Initiate OTP registration */
const sendOtp = async (req, res, next) => {
    try {
        const result = await authService.initiateSendOtp(req.body);
        sendSuccess(res, result, 'OTP sent successfully to email.');
    } catch (err) {
        next(err);
    }
};

/** Verify OTP and create user */
const verifyOtp = async (req, res, next) => {
    try {
        const { email, otp } = req.body;
        const user = await authService.verifyAndCreateUser(email, otp);
        const token = generateToken(user._id);
        const { rawToken } = await authService.issueRefreshToken(user._id);

        setAuthCookies(res, token, rawToken);
        sendSuccess(res, { user, token }, 'Registration successful.', 201);
    } catch (err) {
        next(err);
    }
};

/** Resend OTP */
const resendOtp = async (req, res, next) => {
    try {
        const result = await authService.resendOtp(req.body.email);
        if (!result) {
            return sendError(res, 'SESSION_EXPIRED', 'Session expired. Please register again.', 400);
        }
        sendSuccess(res, { email: req.body.email }, 'OTP resent successfully.');
    } catch (err) {
        next(err);
    }
};

/** Legacy registration without OTP (disabled in production to enforce email verification) */
const register = async (req, res, next) => {
    try {
        if (serverConfig.isProduction) {
            return sendError(
                res,
                'FORBIDDEN',
                'Direct registration is disabled. Please register using email OTP verification.',
                403
            );
        }
        const user = await authService.registerDirectly(req.body);
        const token = generateToken(user._id);
        const { rawToken } = await authService.issueRefreshToken(user._id);

        setAuthCookies(res, token, rawToken);
        sendSuccess(res, { user, token }, 'Registration successful', 201);
    } catch (err) {
        next(err);
    }
};

/** User login */
const login = async (req, res, next) => {
    try {
        const { email, password } = req.body;
        const result = await authService.loginUser(email, password);

        if (result.requires2FA) {
            return sendSuccess(res, { requires2FA: true, email: result.email }, '2FA OTP sent to email', 200);
        }

        const { user } = result;
        const token = generateToken(user._id);
        const { rawToken } = await authService.issueRefreshToken(user._id);

        setAuthCookies(res, token, rawToken);
        sendSuccess(res, { user, token }, 'Login successful');
    } catch (err) {
        next(err);
    }
};

/** Verify 2FA Login */
const verify2FALogin = async (req, res, next) => {
    try {
        const { email, otp } = req.body;
        const user = await authService.verify2FALogin(email, otp);
        const token = generateToken(user._id);
        const { rawToken } = await authService.issueRefreshToken(user._id);

        setAuthCookies(res, token, rawToken);
        sendSuccess(res, { user, token }, 'Login successful');
    } catch (err) {
        next(err);
    }
};

/** Rotate refresh token and issue a fresh short-lived access token */
const refresh = async (req, res, next) => {
    try {
        const incoming = req.cookies?.refreshToken || req.body?.refreshToken;
        const { user, refreshToken } = await authService.rotateRefreshToken(incoming);
        const token = generateToken(user._id);

        setAuthCookies(res, token, refreshToken);
        sendSuccess(res, { user, token }, 'Session refreshed');
    } catch (err) {
        clearAuthCookies(res);
        next(err);
    }
};

/** Toggle 2FA Setting */
const toggle2FA = async (req, res, next) => {
    try {
        const { isEnabled } = req.body;
        const status = await authService.toggle2FA(req.user._id, isEnabled);
        sendSuccess(res, { isTwoFactorEnabled: status }, `Two-Factor Authentication has been ${status ? 'enabled' : 'disabled'}.`);
    } catch (err) {
        next(err);
    }
};

/** Change password (authenticated) */
const changePassword = async (req, res, next) => {
    try {
        const { currentPassword, newPassword } = req.body;
        await authService.changePassword(req.user._id, currentPassword, newPassword);
        clearAuthCookies(res);
        sendSuccess(res, null, 'Password updated successfully. Please log in again.');
    } catch (err) {
        next(err);
    }
};

/** Forgot password (send reset email) */
const forgotPassword = async (req, res, next) => {
    try {
        await authService.initiateForgotPassword(req.body.email);
        sendSuccess(res, null, 'If that email is registered, a password reset link has been sent.');
    } catch (err) {
        next(err);
    }
};

/** Reset password (with token) */
const resetPassword = async (req, res, next) => {
    try {
        const { token, newPassword } = req.body;
        await authService.resetPassword(token, newPassword);
        sendSuccess(res, null, 'Password has been reset successfully. You can now log in.');
    } catch (err) {
        next(err);
    }
};

/** College sub-admin login via College ID */
const collegeAdminLogin = async (req, res, next) => {
    try {
        const { collegeId, password } = req.body;
        const result = await authService.loginCollegeAdmin(collegeId, password, req.ip);

        if (result.requires2FA) {
            return sendSuccess(res, { requires2FA: true, email: result.email }, '2FA OTP sent to email', 200);
        }

        const { user } = result;
        const token = generateToken(user._id);
        const { rawToken } = await authService.issueRefreshToken(user._id);

        setAuthCookies(res, token, rawToken);
        sendSuccess(res, { user, token }, 'College admin logged in');
    } catch (err) {
        next(err);
    }
};

/** Admin login */
const adminLogin = async (req, res, next) => {
    try {
        const { username, password } = req.body;
        const admin = await authService.loginAdmin(username, password);
        const token = generateToken(admin._id);
        const { rawToken } = await authService.issueRefreshToken(admin._id);

        setAuthCookies(res, token, rawToken);
        sendSuccess(res, { token, user: admin }, 'Admin logged in');
    } catch (err) {
        next(err);
    }
};

/** Logout — revokes current refresh token and clears auth cookies */
const logout = async (req, res, next) => {
    try {
        const incoming = req.cookies?.refreshToken || req.body?.refreshToken;
        await authService.revokeRefreshToken(incoming);
        clearAuthCookies(res);
        sendSuccess(res, null, 'Logged out successfully');
    } catch (err) {
        next(err);
    }
};

/** Issue or echo the double-submit CSRF token for browser sessions */
const getCsrfToken = (req, res) => {
    const existing = req.cookies?.[CSRF_COOKIE_NAME];
    const csrfToken = setCsrfCookie(res, existing || null);
    sendSuccess(res, { csrfToken }, 'CSRF token issued');
};

/** Issue a short-lived JWT scoped exclusively to Socket.IO authentication */
const getSocketToken = (req, res) => {
    const token = generateToken.generateSocketToken(req.user._id);
    sendSuccess(res, { token }, 'Socket token issued');
};

/** Get current authenticated user (session check) */
const getMe = (req, res) => {
    const existing = req.cookies?.[CSRF_COOKIE_NAME];
    setCsrfCookie(res, existing || null);
    // req.user is populated by the protect middleware; req.college has subscriptionStatus for students
    const baseUser = typeof req.user?.toObject === 'function' ? req.user.toObject() : req.user;
    const payload = baseUser
        ? {
            ...baseUser,
            collegeStatus: req.college?.subscriptionStatus || null,
            ...(baseUser.role === 'college_admin' && { collegeCode: baseUser.collegeLoginId || null }),
        }
        : baseUser;
    sendSuccess(res, payload, 'Authenticated');
};

module.exports = {
    sendOtp,    verifyOtp,
    resendOtp,
    register,
    login,
    verify2FALogin,
    refresh,
    toggle2FA,
    changePassword, forgotPassword, resetPassword,
    collegeAdminLogin, adminLogin, logout, getMe, getCsrfToken, getSocketToken
};
