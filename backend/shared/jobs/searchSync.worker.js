'use strict';

const { Worker } = require('bullmq');
const redisModule = require('../../config/redis');

const readRedisClient = () =>
    (typeof redisModule.getRedisClient === 'function' ? redisModule.getRedisClient() : redisModule.redisClient);
const {
    executeSyncToElasticsearch,
    executeRemoveFromElasticsearch,
} = require('../services/searchSync');
const { recordBullmqJob } = require('../../config/metrics');
const { isJobExhausted, moveToDeadLetter } = require('./dlq.queue');
const logger = require('../../config/logger');

let searchSyncWorker = null;
let searchSyncWorkerConnection = null;

/**
 * Process queued Elasticsearch indexing and deletion jobs.
 * Uses `strict: true` so transient ES failures trigger BullMQ retries.
 */
const processSearchSyncJob = async (job) => {
    const { index, id, body, requestId } = job.data || {};
    if (!index || !id) {
        throw new Error(`Invalid SearchSyncQueue job payload (job ${job.id})`);
    }

    const start = process.hrtime.bigint();
    return logger.runWithContext({ queue: 'SearchSyncQueue', jobId: job.id, requestId }, async () => {
        try {
            switch (job.name) {
                case 'UPSERT_DOC':
                    await executeSyncToElasticsearch(index, id, body, { strict: true });
                    break;
                case 'DELETE_DOC':
                    await executeRemoveFromElasticsearch(index, id, { strict: true });
                    break;
                default:
                    logger.warn('[SearchSyncWorker] Unknown job name', { jobName: job.name });
            }
            recordBullmqJob('SearchSyncQueue', job.name, 'completed', Number(process.hrtime.bigint() - start) / 1e9);
        } catch (err) {
            recordBullmqJob('SearchSyncQueue', job.name, 'failed', Number(process.hrtime.bigint() - start) / 1e9);
            throw err;
        }
    });
};

const liveClient = readRedisClient();
if (liveClient && !liveClient.isDummy) {
    const initWorker = () => {
        const current = readRedisClient();
        if (searchSyncWorker || !current || current.isDummy || current.status === 'end' || current.status === 'close') return;

        searchSyncWorkerConnection = (typeof redisModule.createDedicatedRedisConnection === 'function'
            ? redisModule.createDedicatedRedisConnection()
            : null) || current;
        searchSyncWorker = new Worker('SearchSyncQueue', processSearchSyncJob, {
            connection: searchSyncWorkerConnection,
            concurrency: 5,
        });

        globalThis[Symbol.for('alumni.searchSyncWorker')] = searchSyncWorker;

        searchSyncWorker.on('failed', (job, err) => {
            logger.error('[BullMQ] SearchSync job failed', {
                queue: 'SearchSyncQueue',
                jobId: job?.id,
                jobName: job?.name,
                attemptsMade: job?.attemptsMade,
                error: err.message,
            });
            if (isJobExhausted(job)) {
                moveToDeadLetter('SearchSyncQueue', job, err).catch(() => {});
            }
        });

        logger.info('BullMQ SearchSyncWorker initialized', { queue: 'SearchSyncQueue' });
    };

    if (liveClient.status === 'ready') {
        initWorker();
    } else if (typeof liveClient.once === 'function') {
        liveClient.once('ready', initWorker);
    }
}

module.exports = {
    get searchSyncWorker() {
        return searchSyncWorker;
    },
    get searchSyncWorkerConnection() {
        return searchSyncWorkerConnection;
    },
    processSearchSyncJob,
};
