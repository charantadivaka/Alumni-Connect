'use strict';

const { server } = require('../shared/config');

// Logger and Sentry are optional — fall back gracefully in isolated environments
let logger;
try { logger = require('../config/logger'); } catch (_) { logger = console; }
let sentry;
try { sentry = require('../config/sentry'); } catch (_) { sentry = null; }

/**
 * Centralized Error Handler
 * ─────────────────────────
 * Must be the LAST middleware registered in server.js.
 * Catches all errors forwarded via next(err).
 *
 * Converts known error types into appropriate HTTP responses
 * so controllers never need to handle infrastructure errors.
 */
const errorHandler = (err, req, res, next) => {
    // Determine status code — prefer err.statusCode, then res.statusCode if already set
    let statusCode = err.statusCode || (res.statusCode !== 200 ? res.statusCode : 500);
    let code    = err.code    || 'INTERNAL_ERROR';
    let message = err.message || 'An unexpected error occurred';
    let details = [];

    // ── Malformed JSON Request Body ──────────────────────────────────────────────
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        statusCode = 400;
        code       = 'INVALID_JSON';
        message    = 'Malformed JSON in request body';
    }

    // ── Typed AppError details ───────────────────────────────────────────────────
    else if (err.isOperational && Array.isArray(err.details)) {
        details = err.details;
    }

    // ── Mongoose Validation Error ────────────────────────────────────────────────
    else if (err.name === 'ValidationError') {
        statusCode = 400;
        code       = 'VALIDATION_ERROR';
        message    = 'Validation failed';
        details    = Object.values(err.errors).map(e => ({
            field:   e.path,
            message: e.message,
        }));
    }

    // ── Mongoose Cast Error (bad ObjectId format) ────────────────────────────────
    else if (err.name === 'CastError') {
        statusCode = 400;
        code       = 'INVALID_ID';
        message    = `Invalid ${err.path}: ${err.value}`;
    }

    // ── Mongoose Duplicate Key ────────────────────────────────────────────────────
    else if (err.code === 11000) {
        statusCode = 409;
        code       = 'DUPLICATE_KEY';
        const keys = Object.keys(err.keyValue || {});
        if (keys.includes('collegeRollNumber')) {
            message = 'Roll number already registered for this college';
        } else {
            const field = keys[0] || 'field';
            message    = `${field} is already taken`;
        }
    }

    // ── JWT Errors ────────────────────────────────────────────────────────────────
    else if (err.name === 'JsonWebTokenError') {
        statusCode = 401;
        code       = 'INVALID_TOKEN';
        message    = 'Invalid or malformed token';
    }
    else if (err.name === 'TokenExpiredError') {
        statusCode = 401;
        code       = 'TOKEN_EXPIRED';
        message    = 'Token has expired. Please log in again.';
    }

    // ── Log server-side errors ────────────────────────────────────────────────────
    if (statusCode >= 500) {
        const safeUrl = typeof logger.sanitizeUrlForLog === 'function'
            ? logger.sanitizeUrlForLog(req.originalUrl)
            : req.originalUrl;
        logger.error(err.message || 'Unhandled server error', {
            requestId: req.requestId || null,
            method: req.method,
            url: safeUrl,
            status: statusCode,
            code,
            stack: err.stack,
        });
        if (sentry && typeof sentry.captureException === 'function') {
            sentry.captureException(err, {
                requestId: req.requestId || null,
                method: req.method,
                url: safeUrl,
                status: statusCode,
                code,
            });
        }
    }

    const clientMessage = (statusCode >= 500 && !err.isOperational && server.isProduction)
        ? 'An unexpected error occurred'
        : message;

    return res.status(statusCode).json({
        success: false,
        message: clientMessage,               // top-level for backward compat
        error: {
            code,
            message: clientMessage,
            details,
        },
        timestamp: new Date().toISOString(),
        requestId: req.requestId || null,
        // Only expose stack trace in development
        ...(server.isDevelopment && statusCode >= 500 && { stack: err.stack }),
    });
};

module.exports = { errorHandler };

