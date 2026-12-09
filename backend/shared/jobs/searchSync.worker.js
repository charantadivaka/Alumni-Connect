'use strict';

const { Worker } = require('bullmq');
const { redisClient } = require('../../config/redis');
const {
    executeSyncToElasticsearch,
    executeRemoveFromElasticsearch,
} = require('../services/searchSync');
const { recordBullmqJob } = require('../../config/metrics');
const logger = require('../../config/logger');

let searchSyncWorker = null;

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

if (redisClient && !redisClient.isDummy) {
    const initWorker = () => {
        if (searchSyncWorker || redisClient.status === 'end' || redisClient.status === 'close') return;

        searchSyncWorker = new Worker('SearchSyncQueue', processSearchSyncJob, {
            connection: redisClient,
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
        });

        console.log('🔍 BullMQ SearchSyncWorker initialized');
    };

    if (redisClient.status === 'ready') {
        initWorker();
    } else {
        redisClient.once('connect', initWorker);
    }
}

module.exports = {
    get searchSyncWorker() {
        return searchSyncWorker;
    },
    processSearchSyncJob,
};
