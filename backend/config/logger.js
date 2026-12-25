'use strict';

const { AsyncLocalStorage } = require('async_hooks');
const path = require('path');
const winston = require('winston');
const { server: serverConfig } = require('../shared/config');

const LOGS_DIR = path.join(__dirname, '..', 'logs');

const logContextStore = new AsyncLocalStorage();

const injectContextFormat = winston.format((info) => {
    const ctx = logContextStore.getStore();
    if (ctx) {
        if (ctx.requestId && !info.requestId) info.requestId = ctx.requestId;
        if (ctx.jobId && !info.jobId) info.jobId = ctx.jobId;
        if (ctx.queue && !info.queue) info.queue = ctx.queue;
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

/** Read the current async correlation context (e.g., to propagate requestId into queues). */
logger.getLogContext = () => logContextStore.getStore() || {};

module.exports = logger;
