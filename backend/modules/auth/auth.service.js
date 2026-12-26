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
const AuditLog = require('../../models/AuditLog');
const { sendOtpEmail, sendPasswordResetEmail } = require('../../utils/emailService');
const { ID_PROOF_MIMES, validateOptionalAsset } = require('../../shared/utils/fileValidation');
const { jwt: jwtConfig, admin: adminConfig, server: serverConfig } = require('../../shared/config');
const { compileSafePattern } = require('../../shared/utils/safeRegex');
const { getRedisClient, invalidatePattern } = require('../../config/redis');
const logger = require('../../config/logger');

const logSecurity = (event, meta = {}) => {
    if (typeof logger.security === 'function') {
        logger.security(event, meta);
    } else if (typeof logger.warn === 'function') {
        logger.warn('security.event', { event, ...meta });
    }
};

const ANALYTICS_CACHE_PATTERN = '__express__:*:/api/admin/analytics*';
const GROWTH_CACHE_PATTERN = '__express__:*:/api/admin/growth*';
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
const storeOtp = async (key, record, preserveTtl = false) => {
    const expiresAt = record.expiresAt || (Date.now() + OTP_TTL_MS);
    const payload = { ...record, attempts: record.attempts ?? 0, expiresAt };
    const rc = getRedisClient();
    if (rc && !rc.isDummy) {
        try {
            let ttlSec = 600;
            if (preserveTtl) {
                const currentTtl = await rc.ttl(`otp:${key}`);
                ttlSec = currentTtl > 0
                    ? currentTtl
                    : Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000));
            }
            await rc.setex(`otp:${key}`, ttlSec, JSON.stringify(payload));
            return;
        } catch (err) {
            logger.warn('[AuthService] Redis storeOtp failed, using in-memory fallback', { error: err.message });
        }
    }
    otpStore.set(key, payload);
};

/** Retrieve OTP record */
const getOtp = async (key) => {
    const rc = getRedisClient();
    if (rc && !rc.isDummy) {
        try {
            const raw = await rc.get(`otp:${key}`);
            return raw ? JSON.parse(raw) : null;
        } catch (err) {
            logger.warn('[AuthService] Redis getOtp failed, checking in-memory fallback', { error: err.message });
        }
    }
    return otpStore.get(key) || null;
};

/**
 * Atomically validate and consume an OTP record so concurrent submissions cannot
 * both redeem the same OTP, while preserving original TTL on incorrect attempts.
 * Returns { status: 'OK', record } | { status: 'MISSING' | 'EXPIRED' | 'INVALID' | 'LOCKED' }.
 */
const CONSUME_OTP_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {'MISSING'} end
local rec = cjson.decode(raw)
if rec.otp == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return {'OK', raw}
end
local attempts = (rec.attempts or 0) + 1
if attempts >= tonumber(ARGV[2]) then
  redis.call('DEL', KEYS[1])
  return {'LOCKED'}
end
rec.attempts = attempts
local pttl = redis.call('PTTL', KEYS[1])
if pttl <= 0 then pttl = 600000 end
redis.call('PSETEX', KEYS[1], pttl, cjson.encode(rec))
return {'INVALID'}
`;

const consumeOtp = async (key, submittedOtp) => {
    const candidate = String(submittedOtp ?? '').trim();
    const rc = getRedisClient();

    if (rc && !rc.isDummy && typeof rc.eval === 'function') {
        try {
            const res = await rc.eval(CONSUME_OTP_LUA, 1, `otp:${key}`, candidate, String(MAX_OTP_ATTEMPTS));
            const status = Array.isArray(res) ? res[0] : null;
            if (status === 'OK') {
                return { status: 'OK', record: JSON.parse(res[1]) };
            }
            if (status === 'LOCKED' || status === 'INVALID' || status === 'MISSING') {
                return { status };
            }
        } catch (err) {
            logger.warn('[AuthService] Redis atomic consumeOtp failed, falling back', { error: err.message });
        }
    }

    // Atomic within single-threaded JS turn when backed by in-memory Map
    const record = otpStore.get(key);
    if (!record) return { status: 'MISSING' };
    if (record.expiresAt && Date.now() > record.expiresAt) {
        otpStore.delete(key);
        return { status: 'EXPIRED' };
    }
    if (record.otp !== candidate) {
        const attempts = (record.attempts || 0) + 1;
        if (attempts >= MAX_OTP_ATTEMPTS) {
            otpStore.delete(key);
            return { status: 'LOCKED' };
        }
        record.attempts = attempts;
        return { status: 'INVALID' };
    }
    otpStore.delete(key);
    return { status: 'OK', record };
};

/** Update OTP record for resend — returns false if session expired */
const updateOtp = async (key, newOtp) => {
    const record = await getOtp(key);
    if (!record) return false;
    record.otp = newOtp;
    record.attempts = 0;
    record.expiresAt = Date.now() + OTP_TTL_MS;
    await storeOtp(key, record, false);
    return record;
};

// ── Public service methods ────────────────────────────────────────────────────

/**
 * Step 1 of registration.
 * Validates uniqueness of email/roll number, checks college roll pattern,
 * generates OTP, stores registration data, sends OTP email.
 */
const checkDuplicateRollNumber = async (collegeId, collegeRollNumber) => {
    if (!collegeRollNumber || !String(collegeRollNumber).trim()) return;
    const trimmed = String(collegeRollNumber).trim();
    const filter = collegeId
        ? { college: collegeId, collegeRollNumber: trimmed }
        : { college: null, collegeRollNumber: trimmed };
    const existingRoll = await User.findOne(filter);
    if (existingRoll) {
        throw Object.assign(new Error('Roll number already registered'), { statusCode: 400 });
    }
};

const assertCollegeAcceptsRegistration = (collegeDoc) => {
    const isExpired = collegeDoc.subscriptionExpiry && new Date(collegeDoc.subscriptionExpiry).getTime() < Date.now();
    const isInactive =
        collegeDoc.isActive === false ||
        (collegeDoc.subscriptionStatus && collegeDoc.subscriptionStatus !== 'Active') ||
        Boolean(isExpired);
    if (isInactive) {
        throw Object.assign(
            new Error('Registration is currently closed for this college because its subscription is not active.'),
            { statusCode: 403 }
        );
    }
};

const initiateSendOtp = async (data) => {
    purgeExpiredOtps();

    const {
        name, password, role, collegeRollNumber, college: collegeId,
        skills, careerInterests, department, graduationYear, company, designation,
        industry, linkedin, bio, idProof, currentYear, gpa,
    } = data;
    const email = normalizeEmail(data.email);

    // Uniqueness checks
    const existingEmail = await User.findOne({ email });
    if (existingEmail) throw Object.assign(new Error('Email already registered'), { statusCode: 400 });

    await checkDuplicateRollNumber(collegeId, collegeRollNumber);
    if (idProof) {
        validateOptionalAsset(idProof, {
            allowedMimes: ID_PROOF_MIMES,
            maxBytes: Math.floor(4 * 1024 * 1024),
            label: 'ID proof',
        });
    }

    // College status & roll-number pattern validation
    if (collegeId) {
        const collegeDoc = await College.findById(collegeId);
        if (!collegeDoc) throw Object.assign(new Error('Selected college not found'), { statusCode: 400 });
        assertCollegeAcceptsRegistration(collegeDoc);

        if (collegeRollNumber) {
            const pattern = compileSafePattern(collegeDoc.rollNumberPattern);
            if (!pattern) {
                logger.error('[AuthService] Unsafe or malformed rollNumberPattern', {
                    collegeId: String(collegeId),
                });
            } else if (!pattern.test(collegeRollNumber.trim())) {
                throw Object.assign(
                    new Error(`Invalid roll number format for ${collegeDoc.name}. Expected: ${collegeDoc.exampleFormat}`),
                    { statusCode: 400 }
                );
            }
        }
    }

    const otp = generateOtp();
    // Pre-hash password before caching pending registration in Redis/memory
    const passwordHash = await bcrypt.hash(password, 12);
    const userData = {
        name, email, password: passwordHash, role, collegeRollNumber,
        college: collegeId || null,
        skills: skills || [],
        careerInterests: Array.isArray(careerInterests) ? careerInterests : [],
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
 * Atomically verifies/consumes OTP, creates user in DB, returns sanitized user.
 */
const verifyAndCreateUser = async (rawEmail, otp) => {
    const email = normalizeEmail(rawEmail);
    const result = await consumeOtp(email, otp);

    if (result.status === 'MISSING') {
        throw Object.assign(
            new Error('No OTP found for this email. Please register again.'),
            { statusCode: 400 }
        );
    }
    if (result.status === 'EXPIRED') {
        throw Object.assign(new Error('OTP has expired. Please register again.'), { statusCode: 400 });
    }
    if (result.status === 'LOCKED') {
        throw Object.assign(
            new Error('Too many incorrect OTP attempts. Please register again.'),
            { statusCode: 429 }
        );
    }
    if (result.status === 'INVALID') {
        throw Object.assign(new Error('Incorrect OTP. Please try again.'), { statusCode: 400 });
    }

    const { userData } = result.record;

    // Final duplicate check (edge case: registered between OTP send and verify)
    const existingEmail = await User.findOne({ email: userData.email });
    if (existingEmail) {
        throw Object.assign(new Error('Email already registered'), { statusCode: 400 });
    }

    try {
        const user = await User.create(userData);
        await Promise.all([
            invalidatePattern(ANALYTICS_CACHE_PATTERN),
            invalidatePattern(GROWTH_CACHE_PATTERN),
        ]);
        return sanitizeUser(user);
    } catch (err) {
        // Restore OTP session (preserving original TTL) only on transient/unexpected failures
        if (err?.code !== 11000 && err?.name !== 'ValidationError') {
            await storeOtp(email, result.record, true);
        }
        throw err;
    }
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
        skills, careerInterests, department, graduationYear, company, designation,
        industry, linkedin, bio, idProof, currentYear, gpa,
    } = data;
    const email = normalizeEmail(data.email);

    if (!['student', 'alumni'].includes(role)) {
        throw Object.assign(new Error('Role must be student or alumni'), { statusCode: 400 });
    }

    const existingEmail = await User.findOne({ email });
    if (existingEmail) throw Object.assign(new Error('Email already registered'), { statusCode: 400 });

    await checkDuplicateRollNumber(collegeId, collegeRollNumber);
    if (idProof) {
        validateOptionalAsset(idProof, {
            allowedMimes: ID_PROOF_MIMES,
            maxBytes: Math.floor(4 * 1024 * 1024),
            label: 'ID proof',
        });
    }

    if (collegeId) {
        const collegeDoc = await College.findById(collegeId);
        if (!collegeDoc) throw Object.assign(new Error('Selected college not found'), { statusCode: 400 });
        assertCollegeAcceptsRegistration(collegeDoc);

        const pattern = compileSafePattern(collegeDoc.rollNumberPattern);
        if (!pattern) {
            logger.error('[AuthService] Unsafe or malformed rollNumberPattern', {
                collegeId: String(collegeId),
            });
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
        careerInterests: Array.isArray(careerInterests) ? careerInterests : [],
        department, bio,
        ...(role === 'alumni' && { graduationYear, company, designation, industry, linkedin, idProof }),
        ...(role === 'student' && { currentYear, gpa }),
    });

    await Promise.all([
        invalidatePattern(ANALYTICS_CACHE_PATTERN),
        invalidatePattern(GROWTH_CACHE_PATTERN),
    ]);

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
        logSecurity('LOGIN_FAILED', {
            reason: user ? 'invalid_password' : 'unknown_user',
            email,
        });
        throw Object.assign(new Error('Invalid credentials'), { statusCode: 401 });
    }

    if (user.isSuspended) {
        logSecurity('LOGIN_BLOCKED', {
            reason: 'account_suspended',
            userId: String(user._id),
            role: user.role,
        });
        throw Object.assign(new Error('Account suspended'), { statusCode: 403 });
    }

    if (user.role === 'college_admin') {
        throw Object.assign(
            new Error('Please sign in using your College ID on the College Admin portal.'),
            { statusCode: 403 }
        );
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
    const result = await consumeOtp(`2fa:${email}`, otp);

    if (result.status === 'MISSING' || result.status === 'EXPIRED') {
        logSecurity('TWO_FA_FAILED', { reason: result.status.toLowerCase(), email });
        throw Object.assign(new Error('OTP expired or invalid. Please login again.'), { statusCode: 400 });
    }
    if (result.status === 'LOCKED') {
        logSecurity('TWO_FA_FAILED', { reason: 'locked', email });
        throw Object.assign(
            new Error('Too many incorrect 2FA attempts. Please login again.'),
            { statusCode: 429 }
        );
    }
    if (result.status === 'INVALID') {
        logSecurity('TWO_FA_FAILED', { reason: 'invalid_otp', email });
        throw Object.assign(new Error('Incorrect OTP. Please try again.'), { statusCode: 400 });
    }

    const user = await User.findById(result.record.userId);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    if (user.isSuspended) {
        logSecurity('LOGIN_BLOCKED', {
            reason: 'account_suspended_2fa',
            userId: String(user._id),
            role: user.role,
        });
        throw Object.assign(new Error('Account suspended'), { statusCode: 403 });
    }

    if (user.role === 'college_admin') {
        throw Object.assign(
            new Error('Please sign in using your College ID on the College Admin portal.'),
            { statusCode: 403 }
        );
    }

    return sanitizeUser(user);
};

/**
 * Toggle 2FA setting for a user.
 */
const toggle2FA = async (userId, isEnabled) => {
    const user = await User.findById(userId);
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    user.isTwoFactorEnabled = isEnabled;
    await user.save();
    logSecurity('TWO_FA_TOGGLED', { userId: String(user._id), enabled: Boolean(isEnabled) });
    return user.isTwoFactorEnabled;
};

/**
 * Change password for an authenticated user.
 */
const changePassword = async (userId, currentPassword, newPassword) => {
    const user = await User.findById(userId).select('+password');
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });

    if (user.role === 'admin') {
        throw Object.assign(
            new Error('Super admin password is managed via ADMIN_PASSWORD_HASH environment configuration.'),
            { statusCode: 400 }
        );
    }

    if (!(await user.comparePassword(currentPassword))) {
        logSecurity('PASSWORD_CHANGE_FAILED', { userId: String(user._id), reason: 'invalid_current_password' });
        throw Object.assign(new Error('Current password incorrect'), { statusCode: 400 });
    }

    user.password = newPassword;
    user.mustChangePassword = false;
    user.passwordChangedAt = new Date();
    await user.save();
    await RefreshToken.updateMany({ userId: user._id, isRevoked: false }, { isRevoked: true });
    logSecurity('PASSWORD_CHANGED', { userId: String(user._id) });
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
    logSecurity('PASSWORD_RESET_REQUESTED', { userId: String(user._id), email: user.email });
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
    user.mustChangePassword = false;
    user.passwordChangedAt = new Date();
    await user.save();
    await PasswordReset.deleteMany({ userId: user._id });
    await RefreshToken.updateMany({ userId: user._id, isRevoked: false }, { isRevoked: true });
    logSecurity('PASSWORD_RESET_COMPLETED', { userId: String(user._id) });
};

/**
 * College sub-admin login using the unique College ID issued after payment.
 */
const loginCollegeAdmin = async (rawCollegeId, password, ip = '') => {
    const collegeLoginId = String(rawCollegeId || '').trim().toUpperCase();
    if (!collegeLoginId || !password) {
        throw Object.assign(new Error('College ID and password are required'), { statusCode: 400 });
    }

    const user = await User.findOne({ collegeLoginId, role: 'college_admin' })
        .select('+password')
        .populate('college', 'name collegeCode subscriptionStatus subscriptionExpiry isActive');

    if (!user || !(await user.comparePassword(password))) {
        logSecurity('COLLEGE_ADMIN_LOGIN_FAILED', {
            collegeLoginId,
            reason: user ? 'invalid_password' : 'unknown_college_id',
        });
        throw Object.assign(new Error('Invalid College ID or password'), { statusCode: 401 });
    }

    if (user.isSuspended) {
        throw Object.assign(new Error('Account suspended. Contact admin.'), { statusCode: 403 });
    }

    if (user.isTwoFactorEnabled) {
        purgeExpiredOtps();
        const otp = generateOtp();
        await storeOtp(`2fa:${normalizeEmail(user.email)}`, { otp, userId: user._id });
        await sendOtpEmail(user.email, otp, user.name);
        return { requires2FA: true, email: user.email };
    }

    user.lastLoginAt = new Date();
    await user.save();

    try {
        await AuditLog.create({
            adminId: user._id,
            actorRole: 'college_admin',
            actorName: user.name,
            actorEmail: user.email,
            actorCollegeCode: user.collegeLoginId || '',
            collegeId: user.college?._id || user.college || null,
            action: 'COLLEGE_ADMIN_LOGIN',
            targetId: user._id,
            targetModel: 'User',
            details: `College sub-admin logged in with College ID ${user.collegeLoginId}`,
            ip,
        });
    } catch (err) {
        logger.error('[AuthService] Failed to write college admin login audit log', {
            collegeId: user.college?._id ? String(user.college._id) : (user.college ? String(user.college) : undefined),
            error: err.message,
        });
    }

    return { user: sanitizeUser(user) };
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
        logSecurity('ADMIN_LOGIN_FAILED', { username: String(username || '').slice(0, 64) });
        throw Object.assign(new Error('Invalid Admin credentials'), { statusCode: 401 });
    }

    let admin = await User.findOne({ email: adminConfig.email });
    if (admin?.isSuspended) {
        throw Object.assign(new Error('Account suspended'), { statusCode: 403 });
    }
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
    const now = new Date();

    // Atomically claim the token so concurrent refresh requests cannot race
    const existing = await RefreshToken.findOneAndUpdate(
        { tokenHash, isRevoked: false, expiresAt: { $gt: now } },
        { $set: { isRevoked: true } },
        { new: false }
    );

    if (!existing) {
        const stored = await RefreshToken.findOne({ tokenHash });
        if (!stored) {
            throw new UnauthorizedError('Invalid refresh token');
        }
        if (stored.isRevoked) {
            await RefreshToken.updateMany({ familyId: stored.familyId }, { isRevoked: true });
            logSecurity('REFRESH_TOKEN_REUSE', {
                userId: stored.userId ? String(stored.userId) : undefined,
                familyId: stored.familyId,
            });
            throw new UnauthorizedError('Refresh token reuse detected. Please log in again.');
        }
        await RefreshToken.updateOne(
            { _id: stored._id, isRevoked: false },
            { $set: { isRevoked: true } }
        );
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
    if (existing._id) {
        await RefreshToken.updateOne(
            { _id: existing._id },
            { $set: { replacedByHash: next.tokenHash } }
        );
    }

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
    loginCollegeAdmin,
    loginAdmin,
    issueRefreshToken,
    rotateRefreshToken,
    revokeRefreshToken,
};
