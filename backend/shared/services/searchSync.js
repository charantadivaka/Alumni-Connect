'use strict';

const { getEsClient } = require('../../config/elasticsearch');
const searchSyncQueueModule = require('../jobs/searchSync.queue');

/**
 * Execute an Elasticsearch document upsert directly.
 * When `strict: true` (used by BullMQ workers), throws if ES is unavailable so the job retries.
 */
const executeSyncToElasticsearch = async (index, id, body, { strict = false } = {}) => {
    const esClient = getEsClient();
    if (!esClient) {
        if (strict) {
            throw new Error(`Elasticsearch client not connected while indexing ${index}/${id}`);
        }
        return false;
    }

    try {
        await esClient.index({
            index,
            id: id.toString(),
            document: body,
        });
        return true;
    } catch (err) {
        if (strict) throw err;
        console.error(`[Elasticsearch] Failed to index ${index} document ${id}:`, err.message);
        return false;
    }
};

/**
 * Execute an Elasticsearch document deletion directly.
 * Ignores 404 Not Found responses. When `strict: true`, throws on transient errors for retry.
 */
const executeRemoveFromElasticsearch = async (index, id, { strict = false } = {}) => {
    const esClient = getEsClient();
    if (!esClient) {
        if (strict) {
            throw new Error(`Elasticsearch client not connected while deleting ${index}/${id}`);
        }
        return false;
    }

    try {
        await esClient.delete({
            index,
            id: id.toString(),
        });
        return true;
    } catch (err) {
        if (err.meta?.statusCode === 404) {
            return true;
        }
        if (strict) throw err;
        console.error(`[Elasticsearch] Failed to delete ${index} document ${id}:`, err.message);
        return false;
    }
};

/**
 * Queue an Elasticsearch upsert via BullMQ when Redis is live,
 * falling back to direct best-effort indexing when Redis is disabled.
 */
const syncToElasticsearch = async (index, id, body) => {
    const docId = id.toString();
    const queue = searchSyncQueueModule.searchSyncQueue;

    if (queue) {
        try {
            await queue.add('UPSERT_DOC', { index, id: docId, body });
            return true;
        } catch (err) {
            console.warn(`[SearchSyncQueue] Failed to enqueue upsert for ${index}/${docId}, falling back:`, err.message);
        }
    }

    return executeSyncToElasticsearch(index, docId, body, { strict: false });
};

/**
 * Queue an Elasticsearch delete via BullMQ when Redis is live,
 * falling back to direct best-effort deletion when Redis is disabled.
 */
const removeFromElasticsearch = async (index, id) => {
    const docId = id.toString();
    const queue = searchSyncQueueModule.searchSyncQueue;

    if (queue) {
        try {
            await queue.add('DELETE_DOC', { index, id: docId });
            return true;
        } catch (err) {
            console.warn(`[SearchSyncQueue] Failed to enqueue delete for ${index}/${docId}, falling back:`, err.message);
        }
    }

    return executeRemoveFromElasticsearch(index, docId, { strict: false });
};

module.exports = {
    syncToElasticsearch,
    removeFromElasticsearch,
    executeSyncToElasticsearch,
    executeRemoveFromElasticsearch,
};
