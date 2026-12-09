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

// Connect to Redis and Elasticsearch first
const redisModule = require('./config/redis');
const { initElasticsearch } = require('./config/elasticsearch');

initElasticsearch().catch((err) => {
    console.error('[Worker] Elasticsearch init failed:', err.message);
});

// Boot the BullMQ workers — each registers itself against its Redis queue
const emailWorkerModule = require('./shared/jobs/email.worker');
const searchSyncWorkerModule = require('./shared/jobs/searchSync.worker');

console.log('📨 Background worker process started (PID %d)', process.pid);

// ── Graceful shutdown ──────────────────────────────────────────────────────────
// SIGTERM is sent by Docker / Kubernetes when stopping a container.
// BullMQ's worker.close() waits for the currently-running job to finish
// before exiting, so in-flight jobs are never silently dropped.
const shutdown = async (signal) => {
    console.log(`[Worker] ${signal} received — draining in-flight jobs...`);
    await Promise.all([
        emailWorkerModule.emailWorker ? emailWorkerModule.emailWorker.close() : Promise.resolve(),
        searchSyncWorkerModule.searchSyncWorker ? searchSyncWorkerModule.searchSyncWorker.close() : Promise.resolve(),
    ]);
    console.log('[Worker] BullMQ workers closed cleanly.');
    const client = redisModule.getRedisClient();
    if (client && !client.isDummy) {
        await client.quit();
        console.log('[Worker] Redis connection closed.');
    }
    process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

// Surface unhandled rejections as visible errors without crashing silently.
// BullMQ already catches processor errors and emits 'failed', so this is a
// last-resort safety net for unexpected failures outside the job processor.
process.on('unhandledRejection', (reason) => {
    console.error('[Worker] Unhandled rejection:', reason);
});
