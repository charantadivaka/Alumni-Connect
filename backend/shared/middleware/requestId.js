'use strict';

/**
 * Request ID Middleware
 * ─────────────────────
 * Attaches a unique request ID to every incoming request and binds it to
 * Winston's AsyncLocalStorage context so all downstream logs correlate.
 */

const { randomUUID } = require('crypto');

let logger = null;
try {
    logger = require('../../config/logger');
} catch (_) {
    logger = null;
}

const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

const resolveRequestId = (rawHeader) => {
    const candidate = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (SAFE_REQUEST_ID_RE.test(trimmed)) {
            return trimmed;
        }
    }
    return randomUUID();
};

const requestId = (req, res, next) => {
    // Honour safe client-provided ID (allows distributed tracing) or generate one
    req.requestId = resolveRequestId(req.headers?.['x-request-id']);

    // Echo it back in the response so clients can correlate
    res.setHeader('X-Request-ID', req.requestId);

    if (logger && typeof logger.runWithContext === 'function') {
        return logger.runWithContext({ requestId: req.requestId }, next);
    }

    return next();
};

module.exports = requestId;
