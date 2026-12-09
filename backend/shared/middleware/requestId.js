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

const requestId = (req, res, next) => {
    // Honour client-provided ID (allows distributed tracing) or generate one
    req.requestId = req.headers['x-request-id'] || randomUUID();

    // Echo it back in the response so clients can correlate
    res.setHeader('X-Request-ID', req.requestId);

    if (logger && typeof logger.runWithContext === 'function') {
        return logger.runWithContext({ requestId: req.requestId }, next);
    }

    return next();
};

module.exports = requestId;
