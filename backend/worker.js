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

// Connect to Redis first (email.worker.js guards on redisClient.status)
const redisModule = require('./config/redis');

// Boot the BullMQ worker — registers itself against the EmailQueue
const emailWorkerModule = require('./shared/jobs/email.worker');

console.log('📨 Email worker process started (PID %d)', process.pid);

// ── Graceful shutdown ──────────────────────────────────────────────────────────
// SIGTERM is sent by Docker / Kubernetes when stopping a container.
// BullMQ's worker.close() waits for the currently-running job to finish
// before exiting, so in-flight emails are never silently dropped.
const shutdown = async (signal) => {
    console.log(`[Worker] ${signal} received — draining in-flight jobs...`);
    const worker = emailWorkerModule.emailWorker;
    if (worker) {
        await worker.close();
        console.log('[Worker] BullMQ worker closed cleanly.');
    }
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
