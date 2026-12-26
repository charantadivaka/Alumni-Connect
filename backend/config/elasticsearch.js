'use strict';

const { Client } = require('@elastic/elasticsearch');
const { elasticsearch: esConfig, server: serverConfig } = require('../shared/config');
const logger = require('./logger');

const ELASTICSEARCH_NODE = esConfig.node || 'http://localhost:9200';

const JOBS_MAPPING = {
    properties: {
        title: { type: 'text' },
        company: { type: 'text' },
        description: { type: 'text' },
        location: { type: 'text', fields: { keyword: { type: 'keyword' } } },
        jobType: { type: 'keyword' },
        skills: { type: 'text', fields: { keyword: { type: 'keyword' } } },
        status: { type: 'keyword' },
        college: { type: 'keyword' },
    },
};

const USERS_MAPPING = {
    properties: {
        name: { type: 'text' },
        company: { type: 'text' },
        designation: { type: 'text' },
        industry: { type: 'text', fields: { keyword: { type: 'keyword' } } },
        skills: { type: 'text', fields: { keyword: { type: 'keyword' } } },
        careerInterests: { type: 'text', fields: { keyword: { type: 'keyword' } } },
        department: { type: 'text', fields: { keyword: { type: 'keyword' } } },
        role: { type: 'keyword' },
        college: { type: 'keyword' },
        verificationStatus: { type: 'keyword' },
        isSuspended: { type: 'boolean' },
        mentorshipAvailability: { type: 'keyword' },
        graduationYear: { type: 'integer' },
        rating: { type: 'float' },
    },
};

let esClient = null;
let isConnected = false;

const ensureIndex = async (client, index, mapping) => {
    const exists = await client.indices.exists({ index });
    if (!exists) {
        await client.indices.create({
            index,
            body: { mappings: mapping },
        });
        logger.info('Created Elasticsearch index', { index });
    } else {
        // Safely apply additive field mappings on existing indices
        try {
            await client.indices.putMapping({
                index,
                properties: mapping.properties,
            });
        } catch (err) {
            logger.warn('Could not update Elasticsearch index mapping', { index, error: err.message });
        }
    }
};

/**
 * Initializes and verifies the Elasticsearch client and required indices.
 */
const initElasticsearch = async () => {
    // Skip whenever ELASTICSEARCH_NODE is unset (in dev or split-cloud production)
    if (!esConfig.node) {
        logger.info('Elasticsearch not configured; search sync is disabled');
        esClient = null;
        isConnected = false;
        return;
    }

    try {
        const isTest = serverConfig.nodeEnv === 'test';
        const client = new Client({
            node: ELASTICSEARCH_NODE,
            auth: esConfig.apiKey ? { apiKey: esConfig.apiKey } : undefined,
            maxRetries: isTest ? 0 : 3,
            requestTimeout: isTest ? 1000 : 5000,
        });

        // Ping to test connectivity before assuming client is alive
        await client.ping();

        await ensureIndex(client, 'jobs', JOBS_MAPPING);
        await ensureIndex(client, 'users', USERS_MAPPING);

        esClient = client;
        isConnected = true;
    } catch (error) {
        if (!esConfig.node && !serverConfig.isProduction) {
            logger.info('Elasticsearch not configured; search sync is disabled for development');
        } else {
            logger.error('Elasticsearch initialization failed', { error: error.message });
        }
        esClient = null;
        isConnected = false;
    }
};

const getEsClient = () => (isConnected ? esClient : null);

module.exports = {
    get esClient() {
        return isConnected ? esClient : null;
    },
    getEsClient,
    initElasticsearch,
    JOBS_MAPPING,
    USERS_MAPPING,
};
