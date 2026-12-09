'use strict';

const { Queue } = require('bullmq');
const { redisClient } = require('../../config/redis');

let searchSyncQueue = null;

/**
 * BullMQ queue for asynchronous Elasticsearch document indexing and deletion
 * with exponential backoff retries when Elasticsearch is temporarily unavailable.
 */
if (redisClient && !redisClient.isDummy) {
    const initQueue = () => {
        if (!searchSyncQueue) {
            searchSyncQueue = new Queue('SearchSyncQueue', {
                connection: redisClient,
                defaultJobOptions: {
                    attempts: 5,
                    backoff: {
                        type: 'exponential',
                        delay: 2000,
                    },
                    removeOnComplete: 100,
                    removeOnFail: 200,
                },
            });
            globalThis[Symbol.for('alumni.searchSyncQueue')] = searchSyncQueue;
            console.log('🔍 BullMQ SearchSyncQueue initialized');
        }
    };

    if (redisClient.status === 'ready') {
        initQueue();
    } else {
        redisClient.once('connect', initQueue);
    }
}

module.exports = {
    get searchSyncQueue() {
        return searchSyncQueue;
    },
};
