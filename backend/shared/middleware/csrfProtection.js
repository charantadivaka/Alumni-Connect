'use strict';

const crypto = require('crypto');
const { server: serverConfig } = require('../config');
const logger = require('../../config/logger');

const logSecurity = (event, meta = {}) => {
    if (typeof logger.security === 'function') {
        logger.security(event, meta);
    } else if (typeof logger.warn === 'function') {
        logger.warn('security.event', { event, ...meta });
    }
};

const CSRF_COOKIE_NAME = 'csrfToken';
const CSRF_HEADER_NAME = 'x-csrf-token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const generateCsrfToken = () => crypto.randomBytes(32).toString('hex');

const getCsrfCookieOptions = () => ({
    httpOnly: false, // Readable by same-origin SPA JS; cross-origin uses X-CSRF-Token header
    secure: serverConfig.isProduction,
    sameSite: serverConfig.isProduction ? 'none' : 'strict',
    path: '/',
});

/**
 * Set the non-HttpOnly double-submit CSRF cookie and mirror it in X-CSRF-Token header.
 */
const setCsrfCookie = (res, existingToken = null) => {
    const token = typeof existingToken === 'string' && existingToken.length >= 32
        ? existingToken
        : generateCsrfToken();

    res.cookie(CSRF_COOKIE_NAME, token, {
        ...getCsrfCookieOptions(),
        maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    res.setHeader('X-CSRF-Token', token);
    return token;
};

/** Clear the CSRF cookie on logout or session invalidation. */
const clearCsrfCookie = (res) => {
    res.cookie(CSRF_COOKIE_NAME, '', {
        ...getCsrfCookieOptions(),
        expires: new Date(0),
    });
};

/**
 * Double-submit cookie + Origin CSRF guard for cookie-authenticated mutations.
 * - Safe methods (GET/HEAD/OPTIONS) and signed webhooks are exempt.
 * - Requests without auth cookies (`jwt` / `refreshToken`) are exempt so anonymous
 *   endpoints and pure Bearer-token API clients work unchanged.
 */
const csrfProtection = (allowedOrigins = []) => (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (req.path === '/api/payments/webhook') return next();

    const hasAuthCookie = Boolean(req.cookies?.jwt || req.cookies?.refreshToken);
    if (!hasAuthCookie) return next();

    const origin = req.headers?.origin;
    if (origin && allowedOrigins.length > 0 && !allowedOrigins.includes(origin)) {
        logSecurity('CSRF_ORIGIN_FORBIDDEN', {
            method: req.method,
            url: req.originalUrl || req.url,
            origin,
            ip: req.ip,
        });
        return res.status(403).json({
            success: false,
            code: 'CSRF_ORIGIN_FORBIDDEN',
            message: 'CSRF validation failed: untrusted request origin.',
        });
    }

    const cookieToken = req.cookies?.[CSRF_COOKIE_NAME];
    const headerToken = req.headers?.[CSRF_HEADER_NAME];

    if (
        typeof cookieToken !== 'string' ||
        typeof headerToken !== 'string' ||
        !cookieToken ||
        cookieToken.length !== headerToken.length
    ) {
        logSecurity('CSRF_TOKEN_INVALID', {
            method: req.method,
            url: req.originalUrl || req.url,
            reason: 'missing_or_length',
            ip: req.ip,
        });
        return res.status(403).json({
            success: false,
            code: 'CSRF_TOKEN_INVALID',
            message: 'CSRF validation failed: missing or invalid CSRF token.',
        });
    }

    const valid = crypto.timingSafeEqual(
        Buffer.from(cookieToken, 'utf8'),
        Buffer.from(headerToken, 'utf8')
    );

    if (!valid) {
        logSecurity('CSRF_TOKEN_INVALID', {
            method: req.method,
            url: req.originalUrl || req.url,
            reason: 'mismatch',
            ip: req.ip,
        });
        return res.status(403).json({
            success: false,
            code: 'CSRF_TOKEN_INVALID',
            message: 'CSRF validation failed: CSRF token mismatch.',
        });
    }

    return next();
};

module.exports = {
    CSRF_COOKIE_NAME,
    csrfProtection,
    setCsrfCookie,
    clearCsrfCookie,
};
