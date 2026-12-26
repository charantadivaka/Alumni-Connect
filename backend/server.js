const express = require('express');
const http = require('http');
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const mongoSanitize = require('express-mongo-sanitize');

dotenv.config();
const { shutdownTracing } = require('./tracing');
const { initSentry, captureException: captureSentryException } = require('./config/sentry');
initSentry();

const config = require('./shared/config');
const { cspDirectives, swaggerCspHeader } = require('./shared/config/csp');
const connectDB = require('./config/db');
const { errorHandler } = require('./middleware/errorMiddleware');
const requestId = require('./shared/middleware/requestId');
const { metricsMiddleware, metricsAuthGuard, metricsHandler } = require('./config/metrics');
const { RedisRateLimitStore, createRateLimitHandler } = require('./shared/middleware/rateLimiter');
const { csrfProtection } = require('./shared/middleware/csrfProtection');
const initSocketManager = require('./shared/events/socketManager');

// Try to load optional performance/monitoring dependencies
let compression, morgan, logger;
try {
    compression = require('compression');
    morgan = require('morgan');
    logger = require('./config/logger');
} catch (e) {
    logger = console;
    logger.warn('⚠️ Performance/Logging modules not found. Run npm install.');
}
const log = logger || console;

// ── Controllers that need the io instance ────────────────────────────────────
// Removed controllers as they no longer need io injection

// ── Connect DB & Elasticsearch (only when executed directly, not when imported in tests) ──
const { initElasticsearch } = require('./config/elasticsearch');
if (require.main === module) {
    connectDB();
    initElasticsearch();
}

const app = express();
// Required for express-rate-limit behind reverse proxies (set TRUST_PROXY_HOPS=2 for Vercel -> Render)
app.set('trust proxy', config.server.trustProxyHops);
const server = http.createServer(app);

// ── Socket.io ────────────────────────────────────────────────────────────────
const io = initSocketManager(server);

// ── Security & Performance ──────────────────────────────────────────────────
app.use(requestId);                                // attach X-Request-ID to every request
app.use(metricsMiddleware);                        // record Prometheus HTTP metrics
app.use(helmet({
    contentSecurityPolicy: {
        directives: cspDirectives,
    },
}));

if (compression) {
    app.use(compression());
}
if (morgan && logger) {
    app.use(
        morgan(
            (tokens, req, res) =>
                JSON.stringify({
                    method: tokens.method(req, res),
                    url: typeof logger.sanitizeUrlForLog === 'function'
                        ? logger.sanitizeUrlForLog(tokens.url(req, res))
                        : tokens.url(req, res),
                    status: Number(tokens.status(req, res)) || 0,
                    responseTimeMs: Number(tokens['response-time'](req, res)) || 0,
                    requestId: req.requestId || null,
                    ip: tokens['remote-addr'](req, res),
                }),
            {
                stream: {
                    write: (raw) => {
                        try {
                            const meta = JSON.parse(raw);
                            logger.info('HTTP request', meta);
                        } catch {
                            logger.info(raw.trim());
                        }
                    },
                },
            }
        )
    );
}

// ── CORS (mounted before globalLimiter so 429 responses include CORS headers) ─
const allowedOrigins = config.server.allowedOrigins || [config.server.clientUrl].filter(Boolean);
app.use(cors({
    origin: (origin, cb) => {
        if (!origin || allowedOrigins.includes(origin)) cb(null, true);
        else cb(Object.assign(new Error('CORS not allowed'), { statusCode: 403 }));
    },
    credentials: true,
    exposedHeaders: ['X-CSRF-Token'],
}));

// ── Rate limiting (Redis-backed when available, graceful local fallback) ───────
const globalLimiter = rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.globalMax,
    standardHeaders: true,
    legacyHeaders: false,
    handler: createRateLimitHandler('global', { message: 'Too many requests, please try again later.' }),
    skip: (req) => req.path === '/health' || req.path === '/health/ready',
    store: new RedisRateLimitStore('rl:global:'),
});
app.use('/api/', globalLimiter);

// ── Webhooks requiring unparsed raw body for HMAC verification ────────────────
const paymentController = require('./modules/payments/payment.controller');
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), paymentController.handleWebhook);

// ── Body, Cookie, NoSQL Sanitization & CSRF Protection ───────────────────────
app.use(express.json({ limit: '5mb' }));    // 5mb for base64 resumes / images
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(mongoSanitize({ replaceWith: '_' }));
app.use(csrfProtection(allowedOrigins));

// ── API Routes ────────────────────────────────────────────────────────────────
app.use('/api/auth', require('./modules/auth/auth.routes'));
app.use('/api/profile', require('./modules/profile/profile.routes'));
app.use('/api/match', require('./modules/match/match.routes'));
app.use('/api/jobs', require('./modules/jobs/job.routes'));
app.use('/api/applications', require('./modules/jobs/application.routes'));
app.use('/api/slots', require('./modules/mentorship/slot.routes'));
app.use('/api/mentorship', require('./modules/mentorship/mentorship.routes'));
app.use('/api/interviews', require('./modules/interviews/interview.routes'));
app.use('/api/messages', require('./modules/messages/message.routes'));
app.use('/api/notifications', require('./modules/notifications/notification.routes'));
app.use('/api/events', require('./modules/events/event.routes'));
app.use('/api/forums', require('./modules/community/forum.routes'));
app.use('/api/stories', require('./modules/community/story.routes'));
app.use('/api/resumes', require('./modules/resumes/resume.routes'));
app.use('/api/referrals', require('./modules/referrals/referral.routes'));
app.use('/api/bookmarks', require('./modules/bookmarks/bookmark.routes'));
app.use('/api/connections', require('./modules/connections/connection.routes'));
app.use('/api/admin', require('./modules/admin/admin.routes'));
app.use('/api/college-admin', require('./modules/collegeAdmin/collegeAdmin.routes'));
app.use('/api/colleges', require('./modules/colleges/college.routes'));
app.use('/api/payments', require('./modules/payments/payment.routes'));

// ── Health checks ─────────────────────────────────────────────────────────────
app.get('/', (req, res) => res.json({ message: '🎓 Alumni Network API running' }));
app.get('/api/health', (req, res) => {
    res.status(200).json({
        status: 'ok',
        uptime: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
    });
});
const fs = require('fs');
const os = require('os');
const path = require('path');

const WORKER_READY_FILE = path.join(os.tmpdir(), 'worker.ready');
const WORKER_HEARTBEAT_STALE_MS = 2 * 60 * 1000;

const checkWorkerStatus = () => {
    if (embeddedEmailWorker || embeddedSearchSyncWorker) return 'embedded';
    try {
        const raw = fs.readFileSync(WORKER_READY_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        const updatedMs = parsed?.updatedAt ? new Date(parsed.updatedAt).getTime() : NaN;
        if (Number.isFinite(updatedMs) && (Date.now() - updatedMs) <= WORKER_HEARTBEAT_STALE_MS) {
            return 'connected';
        }
        return 'stale';
    } catch (_) {
        // Standalone worker containers do not share /tmp with the API container
        return 'external';
    }
};

app.get('/api/health/ready', async (req, res) => {
    const dbReady = mongoose.connection.readyState === 1;
    const { getRedisClient } = require('./config/redis');
    const rc = getRedisClient();
    let redisStatus = 'disabled';
    if (rc && !rc.isDummy) {
        try {
            await rc.ping();
            redisStatus = 'connected';
        } catch {
            redisStatus = 'error';
        }
    }

    let esStatus = 'disabled';
    if (config.elasticsearch?.node) {
        const { getEsClient } = require('./config/elasticsearch');
        const esClient = getEsClient();
        if (!esClient) {
            esStatus = 'degraded';
        } else {
            try {
                await esClient.ping({}, { requestTimeout: 1000 });
                esStatus = 'connected';
            } catch {
                esStatus = 'degraded';
            }
        }
    }

    const workerStatus = checkWorkerStatus();
    const statusCode = dbReady ? 200 : 503;
    return res.status(statusCode).json({
        status: dbReady ? 'ready' : 'not_ready',
        dependencies: {
            mongodb: dbReady ? 'connected' : 'disconnected',
            redis: redisStatus,
            elasticsearch: esStatus,
            worker: workerStatus,
        },
        timestamp: new Date().toISOString(),
    });
});
const { createMetricsLimiter } = require('./shared/middleware/rateLimiter');
const metricsLimiter = createMetricsLimiter();
app.get('/metrics', metricsLimiter, metricsAuthGuard, metricsHandler);

// ── Admin-only BullMQ Dashboard (Bull Board) ─────────────────────────────────
try {
    const { mountBullBoard } = require('./shared/jobs/bullBoard');
    mountBullBoard(app, '/admin/queues');
} catch (e) {
    log.warn('⚠️ Bull Board modules not available; /admin/queues disabled.');
}

// ── Swagger API Documentation ────────────────────────────────────────────────
try {
    const { swaggerUi, specs } = require('./config/swagger');
    const swaggerAuthGuard = (req, res, next) => {
        if (!config.server.isProduction || config.server.enableSwagger) {
            return next();
        }
        const { protect, roleCheck } = require('./middleware/authMiddleware');
        return protect(req, res, (err) => {
            if (err) return next(err);
            return roleCheck(['admin'])(req, res, next);
        });
    };
    app.use(
        '/api-docs',
        swaggerAuthGuard,
        (req, res, next) => {
            // Swagger UI renders inline initialization scripts/styles
            res.setHeader('Content-Security-Policy', swaggerCspHeader);
            next();
        },
        swaggerUi.serve,
        swaggerUi.setup(specs)
    );
    log.info('📄 Swagger docs available at /api-docs');
} catch (e) {
    log.warn('⚠️ Swagger modules not found. Run npm install.');
}

// ── 404 ────────────────────────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ message: 'Route not found' }));

// ── Global error handler ──────────────────────────────────────────────────────
app.use(errorHandler);

// ── Socket.io logic moved to shared/events/socketManager.js ─────────────────

// ── Startup Warnings ─────────────────────────────────────────────────────────
if (!config.cloudinary.isConfigured) {
    log.warn('CLOUDINARY_CLOUD_NAME is not set — files (profile pics, resumes) will be stored as base64 in MongoDB (not suitable for production).');
}

if (!config.redis.url && !config.redis.hostConfigured) {
    log.warn('Redis is not configured — OTP store is in-memory (not scalable).');
} else if (config.server.isProduction && !config.workers.runEmbedded) {
    log.warn('Redis is configured with RUN_EMBEDDED_WORKERS=false — ensure a dedicated background worker (`node worker.js`) is running.');
}

if (config.server.isDevelopment) {
    log.warn('Running in development mode.');
}

// ── Optional Embedded BullMQ Workers (single-service deploys) ────────────────
let embeddedEmailWorker = null;
let embeddedSearchSyncWorker = null;
const startEmbeddedWorkers = () => {
    let started = false;
    const start = () => {
        if (started) return;
        started = true;
        embeddedEmailWorker = require('./shared/jobs/email.worker');
        embeddedSearchSyncWorker = require('./shared/jobs/searchSync.worker');
        log.info('[Server] Embedded BullMQ workers started');
    };
    const { getRedisClient } = require('./config/redis');
    const rc = getRedisClient();
    if (rc && !rc.isDummy && rc.status !== 'ready' && typeof rc.once === 'function') {
        const timer = setTimeout(start, 5000);
        if (timer.unref) timer.unref();
        rc.once('ready', () => { clearTimeout(timer); start(); });
        rc.once('end', () => { clearTimeout(timer); start(); });
    } else {
        start();
    }
};

// ── Start server & graceful shutdown ──────────────────────────────────────────
const PORT = config.server.port;
if (require.main === module) {
    if (config.workers.runEmbedded) {
        startEmbeddedWorkers();
    }
    server.listen(PORT, () => log.info(`🚀 Server listening`, { url: `http://localhost:${PORT}`, port: PORT }));
}

const shutdown = async (signal) => {
    log.info(`[Server] ${signal} received — shutting down gracefully...`);
    const forceTimer = setTimeout(() => {
        log.error('[Server] Forced shutdown after timeout');
        process.exit(1);
    }, 10000);
    if (forceTimer.unref) forceTimer.unref();

    try {
        if (io && typeof io.close === 'function') {
            await new Promise((resolve) => io.close(() => resolve()));
            log.info('[Server] Socket.IO server closed.');
        }
        await new Promise((resolve) => {
            server.close(() => resolve());
            if (typeof server.closeIdleConnections === 'function') {
                server.closeIdleConnections();
            }
        });
        if (io?.presenceStore) {
            await io.presenceStore.cleanupOwnedConnections();
        }
        if (typeof initSocketManager.closeSocketAdapter === 'function') {
            await initSocketManager.closeSocketAdapter();
            log.info('[Server] Socket.IO Redis adapter closed.');
        }
        if (embeddedEmailWorker || embeddedSearchSyncWorker) {
            await Promise.all([
                embeddedEmailWorker?.emailWorker?.close?.().catch(() => {}),
                embeddedSearchSyncWorker?.searchSyncWorker?.close?.().catch(() => {}),
            ]);
            await Promise.all([
                embeddedEmailWorker?.emailWorkerConnection?.quit?.().catch(() => {}),
                embeddedSearchSyncWorker?.searchSyncWorkerConnection?.quit?.().catch(() => {}),
            ]);
            log.info('[Server] Embedded BullMQ workers closed.');
        }
        if (mongoose.connection.readyState !== 0) {
            await mongoose.connection.close();
            log.info('[Server] MongoDB connection closed.');
        }
        const { getRedisClient } = require('./config/redis');
        const rc = getRedisClient();
        if (rc && !rc.isDummy && typeof rc.quit === 'function') {
            await rc.quit();
            log.info('[Server] Redis connection closed.');
        }
        await shutdownTracing();
    } catch (err) {
        log.error('[Server] Error during graceful shutdown', { error: err.message });
    } finally {
        clearTimeout(forceTimer);
    }
    process.exit(0);
};

if (require.main === module) {
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT',  () => shutdown('SIGINT'));
    process.on('unhandledRejection', (reason) => {
        log.error('[Server] Unhandled rejection', {
            error: reason?.message || String(reason),
        });
        captureSentryException(reason instanceof Error ? reason : new Error(String(reason)), {
            source: 'unhandledRejection',
        });
    });
}

module.exports = { app, server };
