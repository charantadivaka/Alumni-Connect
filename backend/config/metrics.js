'use strict';

const crypto = require('crypto');
const client = require('prom-client');
const { metrics: metricsConfig } = require('../shared/config');
const { protect, roleCheck } = require('../middleware/authMiddleware');

const register = new client.Registry();

// Collect default Node.js runtime metrics (CPU, memory, event loop, GC)
client.collectDefaultMetrics({ register });

const httpRequestsTotal = new client.Counter({
    name: 'http_requests_total',
    help: 'Total number of HTTP requests processed',
    labelNames: ['method', 'route', 'status_code'],
    registers: [register],
});

const httpRequestDurationSeconds = new client.Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request latency in seconds',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register],
});

const socketConnectionsActive = new client.Gauge({
    name: 'socket_connections_active',
    help: 'Number of currently connected Socket.IO clients on this instance',
    registers: [register],
});

const socketEventsTotal = new client.Counter({
    name: 'socket_events_total',
    help: 'Total Socket.IO events handled by event name and outcome',
    labelNames: ['event', 'status'],
    registers: [register],
});

const cacheRequestsTotal = new client.Counter({
    name: 'cache_requests_total',
    help: 'Redis GET cache middleware lookups by outcome',
    labelNames: ['outcome'],
    registers: [register],
});

const bullmqJobsTotal = new client.Counter({
    name: 'bullmq_jobs_total',
    help: 'Total BullMQ background jobs processed by queue, job name, and status',
    labelNames: ['queue', 'job_name', 'status'],
    registers: [register],
});

const bullmqJobDurationSeconds = new client.Histogram({
    name: 'bullmq_job_duration_seconds',
    help: 'Duration of BullMQ background job execution in seconds',
    labelNames: ['queue', 'job_name', 'status'],
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 15],
    registers: [register],
});

const elasticsearchFallbackTotal = new client.Counter({
    name: 'elasticsearch_fallback_total',
    help: 'Count of Elasticsearch query errors falling back to MongoDB',
    labelNames: ['operation'],
    registers: [register],
});

const auditLogFailuresTotal = new client.Counter({
    name: 'audit_log_failures_total',
    help: 'Total failed attempts to persist AuditLog entries',
    registers: [register],
});

const normalizeRouteLabel = (req, res) => {
    if (req.route?.path) {
        return `${req.baseUrl || ''}${req.route.path}`;
    }
    const rawPath = req.path || req.originalUrl?.split('?')[0] || 'unmatched';
    if (rawPath === '/metrics' || rawPath === '/api/health' || rawPath === '/api/health/ready') {
        return rawPath;
    }
    if (res?.statusCode === 404) {
        return 'unmatched';
    }
    return rawPath.replace(/\/[0-9a-fA-F]{24}(?=\/|$)/g, '/:id');
};

/** Express middleware that records request count and latency histogram. */
const metricsMiddleware = (req, res, next) => {
    if (req.path === '/metrics') return next();
    const start = process.hrtime.bigint();

    res.on('finish', () => {
        const elapsedSec = Number(process.hrtime.bigint() - start) / 1e9;
        const labels = {
            method: req.method,
            route: normalizeRouteLabel(req, res),
            status_code: String(res.statusCode || 200),
        };
        httpRequestsTotal.inc(labels);
        httpRequestDurationSeconds.observe(labels, elapsedSec);
    });

    next();
};

/**
 * Guard /metrics with either a static scraper bearer token (`METRICS_TOKEN`)
 * or an authenticated `admin` JWT session.
 */
const metricsAuthGuard = (req, res, next) => {
    const expectedToken = metricsConfig.token;
    const authHeader = req.headers?.authorization || '';

    if (expectedToken && authHeader.startsWith('Bearer ')) {
        const supplied = authHeader.slice(7).trim();
        const a = Buffer.from(expectedToken, 'utf8');
        const b = Buffer.from(supplied, 'utf8');
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
            return next();
        }
    }

    return protect(req, res, (err) => {
        if (err) return next(err);
        return roleCheck(['admin'])(req, res, next);
    });
};

const metricsHandler = async (req, res, next) => {
    try {
        res.set('Content-Type', register.contentType);
        res.end(await register.metrics());
    } catch (err) {
        next(err);
    }
};

const recordCacheOutcome = (outcome) => cacheRequestsTotal.inc({ outcome });
const incSocketConnections = () => socketConnectionsActive.inc();
const decSocketConnections = () => socketConnectionsActive.dec();
const recordSocketEvent = (event, status = 'ok') => socketEventsTotal.inc({ event, status });
const recordBullmqJob = (queue, jobName, status, durationSec = 0) => {
    const labels = { queue, job_name: jobName || 'unknown', status };
    bullmqJobsTotal.inc(labels);
    bullmqJobDurationSeconds.observe(labels, durationSec);
};
const recordEsFallback = (operation) => elasticsearchFallbackTotal.inc({ operation });
const recordAuditLogFailure = () => auditLogFailuresTotal.inc();

module.exports = {
    register,
    metricsMiddleware,
    metricsAuthGuard,
    metricsHandler,
    normalizeRouteLabel,
    recordCacheOutcome,
    incSocketConnections,
    decSocketConnections,
    recordSocketEvent,
    recordBullmqJob,
    recordEsFallback,
    recordAuditLogFailure,
};
