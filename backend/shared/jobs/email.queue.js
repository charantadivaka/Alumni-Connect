'use strict';

const { Queue } = require('bullmq');
const redisModule = require('../../config/redis');
const logger = require('../../config/logger');

const readRedisClient = () =>
    (typeof redisModule.getRedisClient === 'function' ? redisModule.getRedisClient() : redisModule.redisClient);

let emailQueue = null;

/**
 * BullMQ requires a live Redis connection before creating a Queue.
 * Defer instantiation until 'ready' and configure retries + cleanup so
 * sensitive OTP payloads do not linger in Redis.
 */
const liveClient = readRedisClient();
if (liveClient && !liveClient.isDummy) {
    const initQueue = () => {
        const current = readRedisClient();
        if (!emailQueue && current && !current.isDummy) {
            emailQueue = new Queue('EmailQueue', {
                connection: current,
                defaultJobOptions: {
                    attempts: 4,
                    backoff: {
                        type: 'exponential',
                        delay: 2000,
                    },
                    removeOnComplete: true,
                    removeOnFail: 100,
                },
            });
            globalThis[Symbol.for('alumni.emailQueue')] = emailQueue;
            logger.info('BullMQ EmailQueue initialized', { queue: 'EmailQueue' });
        }
    };

    if (liveClient.status === 'ready') {
        initQueue();
    } else if (typeof liveClient.once === 'function') {
        liveClient.once('ready', initQueue);
    }
}

// Export as getter so callers always get the up-to-date reference
module.exports = { get emailQueue() { return emailQueue; } };
