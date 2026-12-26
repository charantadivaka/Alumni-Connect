'use strict';

const { Queue } = require('bullmq');
const redisModule = require('../../config/redis');
const logger = require('../../config/logger');

const readRedisClient = () =>
    (typeof redisModule.getRedisClient === 'function' ? redisModule.getRedisClient() : redisModule.redisClient);

let searchSyncQueue = null;

/**
 * BullMQ queue for asynchronous Elasticsearch document indexing and deletion
 * with exponential backoff retries when Elasticsearch is temporarily unavailable.
 */
const liveClient = readRedisClient();
if (liveClient && !liveClient.isDummy) {
    const initQueue = () => {
        const current = readRedisClient();
        if (!searchSyncQueue && current && !current.isDummy) {
            searchSyncQueue = new Queue('SearchSyncQueue', {
                connection: current,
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
            logger.info('BullMQ SearchSyncQueue initialized', { queue: 'SearchSyncQueue' });
        }
    };

    if (liveClient.status === 'ready') {
        initQueue();
    } else if (typeof liveClient.once === 'function') {
        liveClient.once('ready', initQueue);
    }
}

module.exports = {
    get searchSyncQueue() {
        return searchSyncQueue;
    },
};
