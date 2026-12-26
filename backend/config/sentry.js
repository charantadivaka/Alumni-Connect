'use strict';

const Sentry = require('@sentry/node');
const { observability: obsConfig, server: serverConfig } = require('../shared/config');
const logger = require('./logger');

let initialized = false;

/** Scrub sensitive headers, cookies, query tokens, and body/extra secrets before sending to Sentry. */
const scrubSentryEvent = (event) => {
    if (!event || typeof event !== 'object') return event;

    if (event.request) {
        if (event.request.url && typeof logger.sanitizeUrlForLog === 'function') {
            event.request.url = logger.sanitizeUrlForLog(event.request.url);
        }
        if (event.request.headers && typeof logger.redactValue === 'function') {
            event.request.headers = logger.redactValue(event.request.headers);
        }
        if (event.request.cookies) {
            event.request.cookies = '[REDACTED]';
        }
        if (event.request.data && typeof logger.redactValue === 'function') {
            event.request.data = logger.redactValue(event.request.data);
        }
    }

    if (event.extra && typeof logger.redactValue === 'function') {
        event.extra = logger.redactValue(event.extra);
    }

    return event;
};

/**
 * Initialize Sentry / GlitchTip on the backend only when SENTRY_DSN is configured.
 * Safe no-op in dev/tests without a DSN.
 */
const initSentry = (options = {}) => {
    const dsn = options.dsn ?? obsConfig?.sentryDsn;
    if (!dsn || initialized) return false;

    const sampleRate = Number(options.tracesSampleRate ?? obsConfig?.sentryTracesSampleRate ?? 0.1);
    Sentry.init({
        dsn,
        environment: options.environment ?? obsConfig?.sentryEnvironment ?? serverConfig.nodeEnv,
        release: options.release ?? obsConfig?.sentryRelease ?? undefined,
        tracesSampleRate: Number.isFinite(sampleRate) ? sampleRate : 0.1,
        beforeSend: scrubSentryEvent,
    });

    initialized = true;
    logger.info('Sentry error tracking initialized', {
        environment: options.environment ?? obsConfig?.sentryEnvironment ?? serverConfig.nodeEnv,
    });
    return true;
};

/** Capture an exception with correlation context when Sentry is active (no-op otherwise). */
const captureException = (err, context = {}) => {
    if (!initialized || !err) return null;
    const logCtx = typeof logger.getLogContext === 'function' ? logger.getLogContext() : {};
    const merged = { ...logCtx, ...context };

    return Sentry.withScope((scope) => {
        if (merged.requestId) scope.setTag('requestId', String(merged.requestId));
        if (merged.role) scope.setTag('role', String(merged.role));
        if (merged.collegeId) scope.setTag('collegeId', String(merged.collegeId));
        if (merged.queue) scope.setTag('queue', String(merged.queue));
        if (merged.userId) scope.setUser({ id: String(merged.userId) });
        if (Object.keys(merged).length > 0) {
            scope.setExtras(typeof logger.redactValue === 'function' ? logger.redactValue(merged) : merged);
        }
        return Sentry.captureException(err);
    });
};

const isSentryInitialized = () => initialized;

module.exports = {
    initSentry,
    captureException,
    scrubSentryEvent,
    isSentryInitialized,
};
