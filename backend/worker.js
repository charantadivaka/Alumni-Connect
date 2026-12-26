'use strict';

/**
 * Standalone Email Worker Process
 * ────────────────────────────────
 * Runs the BullMQ EmailWorker in its own OS process, completely
 * isolated from the HTTP / Socket.io server.
 *
 * Benefits:
 *  - A stalled or crashing job cannot bring down the web server.
 *  - Worker replicas can be scaled independently of the API tier.
 *  - Memory leaks in email jobs are contained to this process.
 *
 * Entry point used by docker-compose `email-worker` service:
 *   command: node worker.js
 */

require('dotenv').config();
const { shutdownTracing } = require('./tracing');
const { initSentry, captureException: captureSentryException } = require('./config/sentry');
initSentry();

const fs = require('fs');
const os = require('os');
const path = require('path');

let logger;
try { logger = require('./config/logger'); } catch (_) { logger = console; }

const WORKER_READY_FILE = path.join(os.tmpdir(), 'worker.ready');
const HEARTBEAT_INTERVAL_MS = 30 * 1000;
const startedAtIso = new Date().toISOString();

const writeWorkerHeartbeat = () => {
    try {
        fs.writeFileSync(
            WORKER_READY_FILE,
            JSON.stringify({
                pid: process.pid,
                startedAt: startedAtIso,
                updatedAt: new Date().toISOString(),
            })
        );
    } catch (_) { /* ignore */ }
};

// Connect to Redis and Elasticsearch first
const redisModule = require('./config/redis');
const { initElasticsearch } = require('./config/elasticsearch');
const { refreshBullmqQueueMetrics } = require('./config/metrics');

let emailWorkerModule = null;
let searchSyncWorkerModule = null;
let heartbeatTimer = null;

const bootstrap = async () => {
    try {
        await initElasticsearch();
    } catch (err) {
        logger.error('[Worker] Elasticsearch init failed', { error: err.message });
    }

    const client = redisModule.getRedisClient();
    if (client && !client.isDummy && client.status !== 'ready') {
        await new Promise((resolve) => {
            const timeout = setTimeout(resolve, 5000);
            if (typeof client.once === 'function') {
                client.once('ready', () => { clearTimeout(timeout); resolve(); });
                client.once('end', () => { clearTimeout(timeout); resolve(); });
            } else {
                clearTimeout(timeout);
                resolve();
            }
        });
    }

    // Boot the BullMQ workers after ES initializes so queued search jobs find ES ready
    emailWorkerModule = require('./shared/jobs/email.worker');
    searchSyncWorkerModule = require('./shared/jobs/searchSync.worker');

    writeWorkerHeartbeat();
    heartbeatTimer = setInterval(async () => {
        writeWorkerHeartbeat();
        const snapshots = await refreshBullmqQueueMetrics();
        for (const [queueName, counts] of Object.entries(snapshots)) {
            if ((counts.failed || 0) > 0 || (counts.waiting || 0) > 100) {
                logger.warn('[Worker] BullMQ queue depth alert', {
                    queue: queueName,
                    waiting: counts.waiting || 0,
                    active: counts.active || 0,
                    failed: counts.failed || 0,
                    delayed: counts.delayed || 0,
                });
            }
        }
    }, HEARTBEAT_INTERVAL_MS);
    if (heartbeatTimer.unref) heartbeatTimer.unref();

    logger.info('Background worker process started', { pid: process.pid });
};

bootstrap().catch((err) => {
    logger.error('[Worker] Fatal bootstrap error', { error: err.message });
    process.exit(1);
});

// ── Graceful shutdown ──────────────────────────────────────────────────────────
// SIGTERM is sent by Docker / Kubernetes when stopping a container.
// BullMQ's worker.close() waits for the currently-running job to finish
// before exiting, so in-flight jobs are never silently dropped.
const shutdown = async (signal) => {
    logger.info(`[Worker] ${signal} received — draining in-flight jobs...`);
    if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
    }
    try { fs.unlinkSync(WORKER_READY_FILE); } catch (_) { /* ignore */ }
    await Promise.all([
        emailWorkerModule?.emailWorker ? emailWorkerModule.emailWorker.close() : Promise.resolve(),
        searchSyncWorkerModule?.searchSyncWorker ? searchSyncWorkerModule.searchSyncWorker.close() : Promise.resolve(),
    ]);
    await Promise.all([
        emailWorkerModule?.emailWorkerConnection?.quit?.().catch(() => {}),
        searchSyncWorkerModule?.searchSyncWorkerConnection?.quit?.().catch(() => {}),
    ]);
    logger.info('[Worker] BullMQ workers closed cleanly.');
    const client = redisModule.getRedisClient();
    if (client && !client.isDummy && typeof client.quit === 'function') {
        await client.quit();
        logger.info('[Worker] Redis connection closed.');
    }
    await shutdownTracing();
    process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

// Surface unhandled rejections as visible errors without crashing silently.
// BullMQ already catches processor errors and emits 'failed', so this is a
// last-resort safety net for unexpected failures outside the job processor.
process.on('unhandledRejection', (reason) => {
    logger.error('[Worker] Unhandled rejection', { reason: reason?.message || String(reason) });
    captureSentryException(reason instanceof Error ? reason : new Error(String(reason)), {
        source: 'worker.unhandledRejection',
    });
});
