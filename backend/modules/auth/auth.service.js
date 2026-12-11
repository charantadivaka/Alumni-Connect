'use strict';

/**
 * Auth Service
 * ─────────────
 * All authentication business logic lives here.
 * The controller only validates input and calls these functions.
 *
 * Responsibilities:
 *  - OTP generation, storage, retrieval, deletion (Redis-backed with in-memory fallback)
 *  - User registration (post-OTP verification)
 *  - Login credential checking
 *  - Password management (change, forgot, reset)
 *  - Admin login / auto-creation
 */

const crypto = require('crypto');
const bcrypt = require('bcrypt');
const User = require('../../models/User');
const College = require('../../models/College');
const PasswordReset = require('../../models/PasswordReset');
const RefreshToken = require('../../models/RefreshToken');
const { sendOtpEmail, sendPasswordResetEmail } = require('../../utils/emailService');
const { jwt: jwtConfig, admin: adminConfig, server: serverConfig } = require('../../shared/config');
const { compileSafePattern } = require('../../shared/utils/safeRegex');
const { getRedisClient } = require('../../config/redis');
const {
    BadRequestError,
    UnauthorizedError,
    ForbiddenError,
    NotFoundError,
    TooManyRequestsError,
} = require('../../shared/utils/AppError');

const otpStore = new Map();       // email -> { otp, attempts, userData, expiresAt }
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_OTP_ATTEMPTS = 5;

/** Strip password field when returning a user record from auth operations */
const sanitizeUser = (user) => {
    if (!user) return user;
    const obj = typeof user.toObject === 'function' ? user.toObject() : { ...user };
    delete obj.password;
    return obj;
};

/** Normalize email addresses consistently across OTP keys and DB queries */
const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

/** Generate a cryptographically safe 6-digit OTP */
const generateOtp = () => String(crypto.randomInt(100000, 1000000));

/** Remove expired OTP records from the in-memory store */
const purgeExpiredOtps = () => {
    const now = Date.now();
    for (const [key, val] of otpStore.entries()) {
        if (val.expiresAt < now) otpStore.delete(key);
    }
};

/** Persist OTP — prefers live Redis (TTL handled by Redis), falls back to Map */
const storeOtp = async (key, record) => {
    const payload = { ...record, attempts: record.attempts ?? 0 };
    const rc = getRedisClient();
    if (rc && !rc.isDummy) {
        try {
            await rc.setex(`otp:${key}`, 600, JSON.stringify(payload));
            return;
        } catch (err) {
            console.warn('[AuthService] Redis storeOtp failed, using in-memory fallback:', err.message);
        }
    }
    otpStore.set(key, { ...payload, expiresAt: Date.now() + OTP_TTL_MS });
};

/** Retrieve OTP record */
const getOtp = async (key) => {
    const rc = getRedisClient();
    if (rc && !rc.isDummy) {
        try {
            const raw = await rc.get(`otp:${key}`);
            return raw ? JSON.parse(raw) : null;
        } catch (err) {
            console.warn('[AuthService] Redis getOtp failed, checking in-memory fallback:', err.message);
        }
    }
    return otpStore.get(key) || null;
};

/** Delete OTP record after use */
const deleteOtp = async (key) => {
    const rc = getRedisClient();
    if (rc && !rc.isDummy) {
        try {
            await rc.del(`otp:${key}`);
        } catch (_) { /* ignore */ }
    }
    otpStore.delete(key);
};

/** Update OTP record for resend — returns false if session expired */
const updateOtp = async (key, newOtp) => {
    const record = await getOtp(key);
    if (!record) return false;
    record.otp = newOtp;
    record.attempts = 0;
    record.expiresAt = Date.now() + OTP_TTL_MS;
    await storeOtp(key, record);
    return record;
};

// ── Public service methods ────────────────────────────────────────────────────

/**
 * Step 1 of registration.
 * Validates uniqueness of email/roll number, checks college roll pattern,
 * generates OTP, stores registration data, sends OTP email.
 */
const initiateSendOtp = async (data) => {
    purgeExpiredOtps();

    const {
        name, password, role, collegeRollNumber, college: collegeId,
        skills, department, graduationYear, company, designation,
        industry, linkedin, bio, idProof, currentYear, gpa,
    } = data;
    const email = normalizeEmail(data.email);

    // Uniqueness checks
    const existingEmail = await User.findOne({ email });
    if (existingEmail) throw Object.assign(new Error('Email already registered'), { statusCode: 400 });

    if (collegeRollNumber) {
        const existingRoll = await User.findOne({ collegeRollNumber });
        if (existingRoll) throw Object.assign(new Error('Roll number already registered'), { statusCode: 400 });
    }

    // College roll-number pattern validation
    if (collegeId && collegeRollNumber) {
        const collegeDoc = await College.findById(collegeId);
        if (!collegeDoc) throw Object.assign(new Error('Selected college not found'), { statusCode: 400 });

        const pattern = compileSafePattern(collegeDoc.rollNumberPattern);
        if (!pattern) {
            console.error(`[AuthService] Unsafe or malformed rollNumberPattern for college ${collegeId}`);
        } else if (!pattern.test(collegeRollNumber.trim())) {
            throw Object.assign(
                new Error(`Invalid roll number format for ${collegeDoc.name}. Expected: ${collegeDoc.exampleFormat}`),
                { statusCode: 400 }
            );
        }
    }

    const otp = generateOtp();
    const userData = {
        name, email, password, role, collegeRollNumber,
        college: collegeId || null,
        skills: skills || [],
        department, bio,
        ...(role === 'alumni' && { graduationYear, company, designation, industry, linkedin, idProof }),
        ...(role === 'student' && { currentYear, gpa }),
    };

    await storeOtp(email, { otp, userData });
    await sendOtpEmail(email, otp, name);

    return { email };
};

/**
 * Step 2 of registration.
 * Verifies OTP, creates user in DB, returns user document.
 */
const verifyAndCreateUser = async (rawEmail, otp) => {
    const email = normalizeEmail(rawEmail);
    const record = await getOtp(email);

    if (!record) {
        throw Object.assign(
            new Error('No OTP found for this email. Please register again.'),
            { statusCode: 400 }
        );
    }

    // In-memory fallback: check manual expiry
    if (record.expiresAt && Date.now() > record.expiresAt) {
        await deleteOtp(email);
        throw Object.assign(new Error('OTP has expired. Please register again.'), { statusCode: 400 });
    }

    if (record.otp !== String(otp).trim()) {
        const attempts = (record.attempts || 0) + 1;
        if (attempts >= MAX_OTP_ATTEMPTS) {
            await deleteOtp(email);
            throw Object.assign(
                new Error('Too many incorrect OTP attempts. Please register again.'),
                { statusCode: 429 }
            );
        }
        record.attempts = attempts;
        await storeOtp(email, record);
        throw Object.assign(new Error('Incorrect OTP. Please try again.'), { statusCode: 400 });
    }

    const { userData } = record;
    await deleteOtp(email);

    // Final duplicate check (edge case: registered between OTP send and verify)
    const existingEmail = await User.findOne({ email: userData.email });
    if (existingEmail) {
        throw Object.assign(new Error('Email already registered'), { statusCode: 400 });
    }

    const user = await User.create(userData);
    return sanitizeUser(user);
};

/**
 * Resend OTP for a pending registration session.
 * Returns the updated record or false if session expired.
 */
const resendOtp = async (rawEmail) => {
    const email = normalizeEmail(rawEmail);
    const otp = generateOtp();
    const updated = await updateOtp(email, otp);
    if (!updated) return null;

    await sendOtpEmail(email, otp, updated.userData?.name || 'there');
    return updated;
};

/**
 * Legacy direct registration (no OTP step).
 * Kept for backward compat with POST /api/auth/register.
 */
const registerDirectly = async (data) => {
    const {
        name, password, role, collegeRollNumber, college: collegeId,
        skills, department, graduationYear, company, designation,
        industry, linkedin, bio, idProof, currentYear, gpa,
    } = data;
    const email = normalizeEmail(data.email);

    if (!['student', 'alumni'].includes(role)) {
        throw Object.assign(new Error('Role must be student or alumni'), { statusCode: 400 });
    }

    const existingEmail = await User.findOne({ email });
    if (existingEmail) throw Object.assign(new Error('Email already registered'), { statusCode: 400 });

    if (collegeRollNumber) {
        const existingRoll = await User.findOne({ collegeRollNumber });
        if (existingRoll) throw Object.assign(new Error('Roll number already registered'), { statusCode: 400 });
    }

    if (collegeId) {
        const collegeDoc = await College.findById(collegeId);
        if (!collegeDoc) throw Object.assign(new Error('Selected college not found'), { statusCode: 400 });

        const pattern = compileSafePattern(collegeDoc.rollNumberPattern);
        if (!pattern) {
            console.error(`[AuthService] Unsafe or malformed rollNumberPattern for college ${collegeId}`);
        } else if (collegeRollNumber && !pattern.test(collegeRollNumber.trim())) {
            throw Object.assign(
                new Error(`Invalid roll number format for ${collegeDoc.name}. Expected: ${collegeDoc.exampleFormat}`),
                { statusCode: 400 }
            );
        }
    }

    const user = await User.create({
        name, email, password, role, collegeRollNumber,
        college: collegeId || null,
        skills: skills || [],
        department, bio,
        ...(role === 'alumni' && { graduationYear, company, designation, industry, linkedin, idProof }),
        ...(role === 'student' && { currentYear, gpa }),
    });

    return sanitizeUser(user);
};

/**
 * Validate login credentials and return the user document.
 * If user has 2FA enabled, generates OTP and returns requires2FA flag instead.
 */
const loginUser = async (rawEmail, password) => {
    const email = normalizeEmail(rawEmail);
    const user = await User.findOne({ email }).select('+password');

    if (!user || !(await user.comparePassword(password))) {
        throw Object.assign(new Error('Invalid credentials'), { statusCode: 401 });
    }

    if (user.isSuspended) {
        throw Object.assign(new Error('Account suspended'), { statusCode: 403 });
    }

    if (user.isTwoFactorEnabled) {
        // Generate and send OTP for 2FA
        purgeExpiredOtps();
        const otp = generateOtp();
        await storeOtp(`2fa:${email}`, { otp, userId: user._id });
        await sendOtpEmail(user.email, otp, user.name);
        return { requires2FA: true, email: user.email };
    }

    return { user: sanitizeUser(user) };
};

/**
 * Verify 2FA OTP and return user document.
 */
const verify2FALogin = async (rawEmail, otp) => {
    const email = normalizeEmail(rawEmail);
    const record = await getOtp(`2fa:${email}`);

    if (!record || (record.expiresAt && Date.now() > record.expiresAt)) {
        await deleteOtp(`2fa:${email}`);
        throw Object.assign(new Error('OTP expired or invalid. Please login again.'), { statusCode: 400 });
    }

    if (record.otp !== String(otp).trim()) {
        const attempts = (record.attempts || 0) + 1;
        if (attempts >= MAX_OTP_ATTEMPTS) {
            await deleteOtp(`2fa:${email}`);
            throw Object.assign(
                new Error('Too many incorrect 2FA attempts. Please login again.'),
                { statusCode: 429 }
            );
        }
        record.attempts = attempts;
        await storeOtp(`2fa:${email}`, record);
        throw Object.assign(new Error('Incorrect OTP. Please try again.'), { statusCode: 400 });
    }

    await deleteOtp(`2fa:${email}`);
    const user = await User.findById(record.userId);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });

    return user;
};

/**
 * Toggle 2FA setting for a user.
 */
const toggle2FA = async (userId, isEnabled) => {
    const user = await User.findById(userId);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    user.isTwoFactorEnabled = isEnabled;
    await user.save();
    return user.isTwoFactorEnabled;
};

/**
 * Change password for an authenticated user.
 */
const changePassword = async (userId, currentPassword, newPassword) => {
    const user = await User.findById(userId).select('+password');
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });

    if (!(await user.comparePassword(currentPassword))) {
        throw Object.assign(new Error('Current password incorrect'), { statusCode: 400 });
    }

    user.password = newPassword;
    user.passwordChangedAt = new Date();
    await user.save();
    await RefreshToken.updateMany({ userId: user._id, isRevoked: false }, { isRevoked: true });
};

/**
 * Initiate a forgot-password flow: generate token, store hash, send email.
 * Always "succeeds" from the caller's perspective (prevents email enumeration).
 */
const initiateForgotPassword = async (rawEmail) => {
    const email = normalizeEmail(rawEmail);
    const user = await User.findOne({ email });
    if (!user) return; // silent no-op — prevents enumeration

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

    await PasswordReset.deleteMany({ userId: user._id });
    await PasswordReset.create({
        userId: user._id,
        tokenHash,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });

    const resetLink = `${serverConfig.clientUrl}/reset-password?token=${rawToken}`;
    await sendPasswordResetEmail(user.email, resetLink, user.name);
};

/**
 * Complete password reset using the token from the email link.
 */
const resetPassword = async (token, newPassword) => {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const resetRecord = await PasswordReset.findOne({
        tokenHash,
        expiresAt: { $gt: new Date() },
    });

    if (!resetRecord) {
        throw Object.assign(
            new Error('Invalid or expired reset link. Please request a new one.'),
            { statusCode: 400 }
        );
    }

    const user = await User.findById(resetRecord.userId);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });

    user.password = newPassword;
    user.passwordChangedAt = new Date();
    await user.save();
    await PasswordReset.deleteMany({ userId: user._id });
    await RefreshToken.updateMany({ userId: user._id, isRevoked: false }, { isRevoked: true });
};

/**
 * Admin login — validates hardcoded credentials, auto-creates admin user if missing.
 */
const loginAdmin = async (username, password) => {
    if (!adminConfig.passwordHash) {
        throw Object.assign(new Error('Admin login disabled: ADMIN_PASSWORD_HASH not configured'), { statusCode: 500 });
    }
    const isMatch = await bcrypt.compare(password, adminConfig.passwordHash);
    if (username !== adminConfig.username || !isMatch) {
        throw Object.assign(new Error('Invalid Admin credentials'), { statusCode: 401 });
    }

    let admin = await User.findOne({ email: adminConfig.email });
    if (!admin) {
        admin = await User.create({
            name: 'System Admin',
            email: adminConfig.email,
            password: password, // Mongoose pre-save hook will hash this for DB storage
            role: 'admin',
            collegeRollNumber: 'ADMIN001',
        });
    }

    return sanitizeUser(admin);
};

/**
 * Issue a new opaque refresh token stored as a SHA-256 hash in MongoDB.
 */
const issueRefreshToken = async (userId, existingFamilyId = null) => {
    const rawToken = crypto.randomBytes(40).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const familyId = existingFamilyId || crypto.randomUUID();
    const expiresAt = new Date(Date.now() + (jwtConfig.refreshCookieMaxAge || 7 * 24 * 60 * 60 * 1000));

    await RefreshToken.create({
        userId,
        tokenHash,
        familyId,
        expiresAt,
    });

    return { rawToken, tokenHash, familyId };
};

/**
 * Rotate a refresh token with reuse detection.
 * If a revoked token is presented again, the entire session family is revoked.
 */
const rotateRefreshToken = async (rawToken) => {
    if (!rawToken || typeof rawToken !== 'string') {
        throw new UnauthorizedError('Refresh token is required');
    }

    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const existing = await RefreshToken.findOne({ tokenHash });

    if (!existing) {
        throw new UnauthorizedError('Invalid refresh token');
    }

    if (existing.isRevoked) {
        await RefreshToken.updateMany({ familyId: existing.familyId }, { isRevoked: true });
        throw new UnauthorizedError('Refresh token reuse detected. Please log in again.');
    }

    if (existing.expiresAt <= new Date()) {
        existing.isRevoked = true;
        await existing.save();
        throw new UnauthorizedError('Refresh token expired. Please log in again.');
    }

    const user = await User.findById(existing.userId).select('-password');
    if (!user) {
        await RefreshToken.updateMany({ familyId: existing.familyId }, { isRevoked: true });
        throw new UnauthorizedError('User no longer exists');
    }
    if (user.isSuspended) {
        await RefreshToken.updateMany({ familyId: existing.familyId }, { isRevoked: true });
        throw new ForbiddenError('Account suspended. Contact admin.');
    }
    if (user.passwordChangedAt && existing.createdAt < user.passwordChangedAt) {
        await RefreshToken.updateMany({ familyId: existing.familyId }, { isRevoked: true });
        throw new UnauthorizedError('Session invalidated after password change. Please log in again.');
    }

    const next = await issueRefreshToken(user._id, existing.familyId);
    existing.isRevoked = true;
    existing.replacedByHash = next.tokenHash;
    await existing.save();

    return { user, refreshToken: next.rawToken };
};

/** Revoke a single refresh token (on logout). */
const revokeRefreshToken = async (rawToken) => {
    if (!rawToken || typeof rawToken !== 'string') return;
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    await RefreshToken.findOneAndUpdate({ tokenHash }, { isRevoked: true });
};

module.exports = {
    initiateSendOtp,
    verifyAndCreateUser,
    resendOtp,
    registerDirectly,
    loginUser,
    verify2FALogin,
    toggle2FA,
    changePassword,
    initiateForgotPassword,
    resetPassword,
    loginAdmin,
    issueRefreshToken,
    rotateRefreshToken,
    revokeRefreshToken,
};
