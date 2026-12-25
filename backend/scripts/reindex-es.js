'use strict';

require('dotenv').config();

const mongoose = require('mongoose');
const connectDB = require('../config/db');
const { initElasticsearch, getEsClient } = require('../config/elasticsearch');
const User = require('../models/User');
const Job = require('../models/Job');
const { buildUserSearchDoc, buildJobSearchDoc } = require('../shared/services/searchSync');

const flushBatch = async (esClient, index, batch) => {
    if (batch.length === 0) return { indexed: 0, errors: 0 };

    const operations = [];
    for (const item of batch) {
        operations.push({ index: { _index: index, _id: item.id } });
        operations.push(item.doc);
    }

    const res = await esClient.bulk({ operations });
    let errors = 0;
    if (res?.errors && Array.isArray(res.items)) {
        const failed = res.items.filter((it) => Boolean(it.index?.error));
        errors = failed.length;
        failed.slice(0, 5).forEach((it) => {
            console.error(`[Reindex:${index}] Doc ${it.index?._id} error:`, it.index?.error?.reason || it.index?.error);
        });
    }

    return {
        indexed: batch.length - errors,
        errors,
    };
};

const pruneStaleDocs = async (esClient, index, validIds) => {
    if (!esClient || typeof esClient.search !== 'function' || typeof esClient.deleteByQuery !== 'function') {
        return 0;
    }
    try {
        let deleted = 0;
        const { hits } = await esClient.search({
            index,
            body: { _source: false, size: 5000, query: { match_all: {} } },
        });
        const staleIds = (hits?.hits || [])
            .map((h) => h._id)
            .filter((id) => !validIds.has(id));
        if (staleIds.length > 0) {
            await esClient.deleteByQuery({
                index,
                body: { query: { ids: { values: staleIds } } },
            });
            deleted = staleIds.length;
        }
        return deleted;
    } catch (err) {
        console.warn(`[Reindex:${index}] Orphan prune skipped:`, err.message);
        return 0;
    }
};

/**
 * Bulk-index all non-admin Users and Jobs from MongoDB into Elasticsearch.
 */
const reindexAll = async ({
    esClient = getEsClient(),
    UserModel = User,
    JobModel = Job,
    batchSize = 200,
} = {}) => {
    if (!esClient) {
        throw new Error('Elasticsearch client is not connected. Set ELASTICSEARCH_NODE before reindexing.');
    }

    const stats = {
        users: { indexed: 0, errors: 0, pruned: 0 },
        jobs: { indexed: 0, errors: 0, pruned: 0 },
    };

    const userIds = new Set();
    const userCursor = UserModel.find({ role: { $nin: ['admin', 'college_admin'] } })
        .select('name company designation industry skills careerInterests department role college verificationStatus isSuspended mentorshipAvailability graduationYear rating')
        .lean()
        .cursor();

    let batch = [];
    for await (const user of userCursor) {
        const id = user._id.toString();
        userIds.add(id);
        batch.push({ id, doc: buildUserSearchDoc(user) });
        if (batch.length >= batchSize) {
            const res = await flushBatch(esClient, 'users', batch);
            stats.users.indexed += res.indexed;
            stats.users.errors += res.errors;
            batch = [];
        }
    }
    if (batch.length > 0) {
        const res = await flushBatch(esClient, 'users', batch);
        stats.users.indexed += res.indexed;
        stats.users.errors += res.errors;
    }
    stats.users.pruned = await pruneStaleDocs(esClient, 'users', userIds);

    const jobIds = new Set();
    const jobCursor = JobModel.find({})
        .select('title company description location jobType skills status')
        .lean()
        .cursor();

    batch = [];
    for await (const job of jobCursor) {
        const id = job._id.toString();
        jobIds.add(id);
        batch.push({ id, doc: buildJobSearchDoc(job) });
        if (batch.length >= batchSize) {
            const res = await flushBatch(esClient, 'jobs', batch);
            stats.jobs.indexed += res.indexed;
            stats.jobs.errors += res.errors;
            batch = [];
        }
    }
    if (batch.length > 0) {
        const res = await flushBatch(esClient, 'jobs', batch);
        stats.jobs.indexed += res.indexed;
        stats.jobs.errors += res.errors;
    }
    stats.jobs.pruned = await pruneStaleDocs(esClient, 'jobs', jobIds);

    return stats;
};

if (require.main === module) {
    (async () => {
        try {
            await connectDB();
            await initElasticsearch();
            const stats = await reindexAll();
            console.log(
                `✅ Reindex complete — users: ${stats.users.indexed} indexed (${stats.users.errors} errors), jobs: ${stats.jobs.indexed} indexed (${stats.jobs.errors} errors)`
            );
            await mongoose.connection.close();
            process.exit(stats.users.errors + stats.jobs.errors > 0 ? 1 : 0);
        } catch (err) {
            console.error('❌ Elasticsearch reindex failed:', err.message);
            if (mongoose.connection.readyState !== 0) {
                await mongoose.connection.close().catch(() => {});
            }
            process.exit(1);
        }
    })();
}

module.exports = { reindexAll, flushBatch };
