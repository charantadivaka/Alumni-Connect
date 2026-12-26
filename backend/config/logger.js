'use strict';

const { AsyncLocalStorage } = require('async_hooks');
const path = require('path');
const winston = require('winston');
const { server: serverConfig } = require('../shared/config');

const LOGS_DIR = path.join(__dirname, '..', 'logs');
const REDACTED = '[REDACTED]';
const CONTEXT_FIELDS = ['requestId', 'jobId', 'queue', 'userId', 'role', 'collegeId'];
const PRESERVED_INFO_KEYS = new Set(['level', 'message', 'timestamp', 'service', 'stack', 'name']);

const SENSITIVE_KEY_NORMALIZED_RE = /(password|passwd|pwd|secret|token|authorization|cookie|otp|apikey|signature|cvv|ssn)/i;
const SENSITIVE_PASS_RE = /(?:^|[^a-z])pass(?:$|[^a-z])/i;
const EMAIL_KEY_RE = /email/i;

const isSensitiveKey = (key) => {
    if (typeof key !== 'string' || !key) return false;
    const normalized = key.replace(/[^a-zA-Z0-9]/g, '');
    return SENSITIVE_KEY_NORMALIZED_RE.test(normalized) || SENSITIVE_PASS_RE.test(key);
};

const maskEmail = (value) => {
    if (typeof value !== 'string') return value;
    const atIdx = value.indexOf('@');
    if (atIdx <= 0 || atIdx === value.length - 1) return REDACTED;
    const local = value.slice(0, atIdx);
    const domain = value.slice(atIdx + 1);
    return `${local[0]}***@${domain}`;
};

const sanitizeUrlForLog = (rawUrl) => {
    if (typeof rawUrl !== 'string' || !rawUrl.includes('?')) return rawUrl;
    const qIdx = rawUrl.indexOf('?');
    const base = rawUrl.slice(0, qIdx);
    const rest = rawUrl.slice(qIdx + 1);
    const hashIdx = rest.indexOf('#');
    const queryString = hashIdx === -1 ? rest : rest.slice(0, hashIdx);
    const hash = hashIdx === -1 ? '' : rest.slice(hashIdx);

    if (!queryString) return rawUrl;

    const params = queryString.split('&').map((pair) => {
        if (!pair) return pair;
        const eqIdx = pair.indexOf('=');
        const rawKey = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
        let decodedKey = rawKey;
        try {
            decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
        } catch (_) { /* keep rawKey */ }

        if (isSensitiveKey(decodedKey)) {
            return `${rawKey}=${REDACTED}`;
        }
        return pair;
    });

    return `${base}?${params.join('&')}${hash}`;
};

const redactValue = (value, seen = new WeakSet()) => {
    if (value === null || value === undefined || typeof value !== 'object') {
        return value;
    }
    if (value instanceof Date || value instanceof RegExp || Buffer.isBuffer(value)) {
        return value;
    }
    if (seen.has(value)) {
        return '[Circular]';
    }
    seen.add(value);

    if (Array.isArray(value)) {
        return value.map((item) => redactValue(item, seen));
    }

    const out = {};
    for (const [key, val] of Object.entries(value)) {
        if (isSensitiveKey(key)) {
            out[key] = REDACTED;
        } else if (EMAIL_KEY_RE.test(key) && typeof val === 'string' && val.includes('@')) {
            out[key] = maskEmail(val);
        } else if (key === 'url' && typeof val === 'string') {
            out[key] = sanitizeUrlForLog(val);
        } else {
            out[key] = redactValue(val, seen);
        }
    }
    return out;
};

const logContextStore = new AsyncLocalStorage();

const injectContextFormat = winston.format((info) => {
    const ctx = logContextStore.getStore();
    if (ctx) {
        for (const field of CONTEXT_FIELDS) {
            if (ctx[field] !== undefined && ctx[field] !== null && ctx[field] !== '' && info[field] === undefined) {
                info[field] = ctx[field];
            }
        }
    }
    return info;
});

const redactSecretsFormat = winston.format((info) => {
    const seen = new WeakSet();
    seen.add(info);

    for (const key of Object.keys(info)) {
        if (PRESERVED_INFO_KEYS.has(key)) continue;
        const val = info[key];
        if (isSensitiveKey(key)) {
            info[key] = REDACTED;
        } else if (EMAIL_KEY_RE.test(key) && typeof val === 'string' && val.includes('@')) {
            info[key] = maskEmail(val);
        } else if (key === 'url' && typeof val === 'string') {
            info[key] = sanitizeUrlForLog(val);
        } else {
            info[key] = redactValue(val, seen);
        }
    }
    return info;
});

const logger = winston.createLogger({
    level: serverConfig.isProduction ? 'info' : 'debug',
    format: winston.format.combine(
        injectContextFormat(),
        winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
        winston.format.errors({ stack: true }),
        winston.format.splat(),
        redactSecretsFormat(),
        winston.format.json()
    ),
    defaultMeta: { service: 'alumni-network-backend' },
    transports: [
        // File logs are only useful locally; Docker / Render / K8s capture stdout/stderr
        ...(!serverConfig.isProduction
            ? [
                new winston.transports.File({
                    filename: path.join(LOGS_DIR, 'error.log'),
                    level: 'error',
                    maxsize: 5 * 1024 * 1024,
                    maxFiles: 5,
                }),
                new winston.transports.File({
                    filename: path.join(LOGS_DIR, 'combined.log'),
                    maxsize: 10 * 1024 * 1024,
                    maxFiles: 5,
                }),
            ]
            : []),
        // Always emit to Console so Docker / Render / Kubernetes capture stdout/stderr
        new winston.transports.Console({
            format: serverConfig.isProduction
                ? winston.format.combine(winston.format.timestamp(), winston.format.json())
                : winston.format.combine(winston.format.colorize(), winston.format.simple()),
        }),
    ],
});

/** Run `fn` inside an async context whose correlation IDs are injected into all logs. */
logger.runWithContext = (ctx, fn) => logContextStore.run(ctx || {}, fn);

/** Merge additional correlation fields (e.g., userId, role, collegeId) into the active async context. */
logger.setLogContext = (updates) => {
    const ctx = logContextStore.getStore();
    if (!ctx || !updates || typeof updates !== 'object') return;
    for (const [key, value] of Object.entries(updates)) {
        if (value !== undefined && value !== null && value !== '') {
            ctx[key] = value;
        }
    }
};

/** Read the current async correlation context (e.g., to propagate requestId into queues). */
logger.getLogContext = () => logContextStore.getStore() || {};

/** Emit a structured security event (failed logins, token reuse, CSRF/rate-limit blocks). */
logger.security = (event, meta = {}) => logger.warn('security.event', { event, ...meta });

/** Helpers exposed for HTTP access logging and unit tests. */
logger.sanitizeUrlForLog = sanitizeUrlForLog;
logger.redactValue = redactValue;
logger.REDACTED = REDACTED;

module.exports = logger;
