'use strict';

const { getEsClient } = require('../../config/elasticsearch');
const { breakers } = require('../utils/circuitBreaker');
const logger = require('../../config/logger');
const searchSyncQueueModule = require('../jobs/searchSync.queue');

const getCurrentRequestId = () => logger.getLogContext?.().requestId;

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
        await breakers.elasticsearch.execute(
            () => esClient.index({
                index,
                id: id.toString(),
                document: body,
            }),
            { label: 'elasticsearch.index' }
        );
        return true;
    } catch (err) {
        if (strict) throw err;
        logger.error('[Elasticsearch] Failed to index document', {
            index,
            docId: id.toString(),
            error: err.message,
        });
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
        await breakers.elasticsearch.execute(
            () => esClient.delete({
                index,
                id: id.toString(),
            }),
            { label: 'elasticsearch.delete' }
        );
        return true;
    } catch (err) {
        if (err.meta?.statusCode === 404) {
            return true;
        }
        if (strict) throw err;
        logger.error('[Elasticsearch] Failed to delete document', {
            index,
            docId: id.toString(),
            error: err.message,
        });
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
            const requestId = getCurrentRequestId();
            await queue.add('UPSERT_DOC', {
                index,
                id: docId,
                body,
                ...(requestId ? { requestId } : {}),
            });
            return true;
        } catch (err) {
            logger.warn('[SearchSyncQueue] Failed to enqueue upsert, falling back', {
                index,
                docId,
                error: err.message,
            });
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
            const requestId = getCurrentRequestId();
            await queue.add('DELETE_DOC', {
                index,
                id: docId,
                ...(requestId ? { requestId } : {}),
            });
            return true;
        } catch (err) {
            logger.warn('[SearchSyncQueue] Failed to enqueue delete, falling back', {
                index,
                docId,
                error: err.message,
            });
        }
    }

    return executeRemoveFromElasticsearch(index, docId, { strict: false });
};

const buildUserSearchDoc = (doc) => ({
    name: doc.name || '',
    company: doc.company || '',
    designation: doc.designation || '',
    industry: doc.industry || '',
    skills: Array.isArray(doc.skills) ? doc.skills : [],
    careerInterests: Array.isArray(doc.careerInterests) ? doc.careerInterests : [],
    department: doc.department || '',
    role: doc.role,
    college: doc.college ? (doc.college._id ? doc.college._id.toString() : doc.college.toString()) : null,
    verificationStatus: doc.verificationStatus || 'Pending',
    isSuspended: Boolean(doc.isSuspended),
    mentorshipAvailability: doc.mentorshipAvailability || 'Available',
    graduationYear: Number.isFinite(Number(doc.graduationYear)) ? Number(doc.graduationYear) : null,
    rating: typeof doc.rating === 'number' ? doc.rating : 0,
});

const buildJobSearchDoc = (doc) => ({
    title: doc.title || '',
    company: doc.company || '',
    description: doc.description || '',
    location: doc.location || '',
    jobType: doc.jobType || 'Full-time',
    skills: Array.isArray(doc.skills) ? doc.skills : [],
    status: doc.status || 'Active',
    college: doc.college ? (doc.college._id ? doc.college._id.toString() : doc.college.toString()) : null,
});

module.exports = {
    syncToElasticsearch,
    removeFromElasticsearch,
    executeSyncToElasticsearch,
    executeRemoveFromElasticsearch,
    buildUserSearchDoc,
    buildJobSearchDoc,
};
