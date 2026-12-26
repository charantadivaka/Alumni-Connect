'use strict';

const { Queue } = require('bullmq');
const redisModule = require('../../config/redis');
const logger = require('../../config/logger');

const DLQ_NAME = 'DeadLetterQueue';

const readRedisClient = () =>
    (typeof redisModule.getRedisClient === 'function' ? redisModule.getRedisClient() : redisModule.redisClient);

let deadLetterQueue = null;

const liveClient = readRedisClient();
if (liveClient && !liveClient.isDummy) {
    const initQueue = () => {
        const current = readRedisClient();
        if (!deadLetterQueue && current && !current.isDummy) {
            deadLetterQueue = new Queue(DLQ_NAME, {
                connection: current,
                defaultJobOptions: {
                    attempts: 1,
                    removeOnComplete: 100,
                    removeOnFail: 500,
                },
            });
            globalThis[Symbol.for('alumni.deadLetterQueue')] = deadLetterQueue;
            logger.info('BullMQ DeadLetterQueue initialized', { queue: DLQ_NAME });
        }
    };

    if (liveClient.status === 'ready') {
        initQueue();
    } else if (typeof liveClient.once === 'function') {
        liveClient.once('ready', initQueue);
    }
}

/** Determine whether a failed BullMQ job has exhausted all configured retry attempts. */
const isJobExhausted = (job) => {
    if (!job) return false;
    const maxAttempts = Number(job.opts?.attempts) || 1;
    const made = Number(job.attemptsMade) || 0;
    return made >= maxAttempts;
};

/** Scrub sensitive payload fields (OTPs, reset links, tokens, emails) before storing in DLQ. */
const sanitizeJobPayload = (data) => {
    if (!data || typeof data !== 'object') return data ?? null;
    return typeof logger.redactValue === 'function' ? logger.redactValue(data) : data;
};

/**
 * Forward an exhausted job's sanitized metadata into DeadLetterQueue for inspection/alerting.
 * Returns `true` when enqueued, `false` when Redis/DLQ is unavailable or enqueue fails.
 */
const moveToDeadLetter = async (sourceQueue, job, err, queueOverride = null) => {
    const targetQueue = queueOverride || deadLetterQueue;
    const entry = {
        sourceQueue,
        originalJobId: job?.id ? String(job.id) : null,
        jobName: job?.name || 'unknown',
        attemptsMade: Number(job?.attemptsMade) || 0,
        failedReason: err?.message || job?.failedReason || 'Unknown failure',
        requestId: job?.data?.requestId || null,
        data: sanitizeJobPayload(job?.data),
        failedAt: new Date().toISOString(),
    };

    logger.error('[DLQ] Job exhausted retries', {
        queue: DLQ_NAME,
        sourceQueue,
        jobId: entry.originalJobId,
        jobName: entry.jobName,
        attemptsMade: entry.attemptsMade,
        error: entry.failedReason,
    });

    if (!targetQueue || typeof targetQueue.add !== 'function') {
        return false;
    }

    try {
        await targetQueue.add(`${sourceQueue}:${entry.jobName}`, entry);
        return true;
    } catch (dlqErr) {
        logger.error('[DLQ] Failed to enqueue dead-letter record', {
            sourceQueue,
            jobId: entry.originalJobId,
            error: dlqErr.message,
        });
        return false;
    }
};

module.exports = {
    DLQ_NAME,
    get deadLetterQueue() {
        return deadLetterQueue;
    },
    isJobExhausted,
    sanitizeJobPayload,
    moveToDeadLetter,
};
