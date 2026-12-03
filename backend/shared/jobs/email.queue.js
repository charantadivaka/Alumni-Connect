'use strict';

const { Queue } = require('bullmq');
const { redisClient } = require('../../config/redis');

let emailQueue = null;

/**
 * BullMQ requires a live Redis connection before creating a Queue.
 * We defer instantiation until the 'connect' event fires to avoid the
 * race condition where the client exists but hasn't connected yet.
 */
if (redisClient && !redisClient.isDummy) {
    const initQueue = () => {
        if (!emailQueue) {
            emailQueue = new Queue('EmailQueue', { connection: redisClient });
        globalThis[Symbol.for('alumni.emailQueue')] = emailQueue;
            console.log('📨 BullMQ EmailQueue initialized');
        }
    };

    // If already connected (e.g. module loaded after connect), init immediately
    if (redisClient.status === 'ready') {
        initQueue();
    } else {
        redisClient.once('connect', initQueue);
    }
}

// Export as getter so callers always get the up-to-date reference
module.exports = { get emailQueue() { return emailQueue; } };
