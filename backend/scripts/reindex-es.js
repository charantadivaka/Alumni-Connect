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
        errors = res.items.filter((it) => Boolean(it.index?.error)).length;
    }

    return {
        indexed: batch.length - errors,
        errors,
    };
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
        users: { indexed: 0, errors: 0 },
        jobs: { indexed: 0, errors: 0 },
    };

    const userCursor = UserModel.find({ role: { $ne: 'admin' } })
        .select('name company designation industry skills careerInterests department role college verificationStatus isSuspended mentorshipAvailability graduationYear rating')
        .lean()
        .cursor();

    let batch = [];
    for await (const user of userCursor) {
        batch.push({ id: user._id.toString(), doc: buildUserSearchDoc(user) });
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

    const jobCursor = JobModel.find({})
        .select('title company description location jobType skills status')
        .lean()
        .cursor();

    batch = [];
    for await (const job of jobCursor) {
        batch.push({ id: job._id.toString(), doc: buildJobSearchDoc(job) });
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
