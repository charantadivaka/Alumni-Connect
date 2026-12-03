'use strict';

const { Client } = require('@elastic/elasticsearch');
const { elasticsearch: esConfig, server: serverConfig } = require('../shared/config');

const ELASTICSEARCH_NODE = esConfig.node || 'http://localhost:9200';

let esClient = null;
let isConnected = false;

/**
 * Initializes and verifies the Elasticsearch client and required indices.
 */
const initElasticsearch = async () => {
    // If not in production and no explicit node provided, skip to avoid spamming connection errors
    if (!esConfig.node && !serverConfig.isProduction) {
        console.log('📦 Elasticsearch not configured. Search sync is disabled for development.');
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

        const jobsIndexExists = await client.indices.exists({ index: 'jobs' });
        if (!jobsIndexExists) {
            await client.indices.create({
                index: 'jobs',
                body: {
                    mappings: {
                        properties: {
                            title: { type: 'text' },
                            company: { type: 'text' },
                            description: { type: 'text' },
                            location: { type: 'keyword' },
                            jobType: { type: 'keyword' },
                            skills: { type: 'keyword' },
                            status: { type: 'keyword' }
                        }
                    }
                }
            });
            console.log('✅ Created "jobs" index in Elasticsearch');
        }

        const usersIndexExists = await client.indices.exists({ index: 'users' });
        if (!usersIndexExists) {
            await client.indices.create({
                index: 'users',
                body: {
                    mappings: {
                        properties: {
                            name: { type: 'text' },
                            company: { type: 'text' },
                            designation: { type: 'text' },
                            industry: { type: 'keyword' },
                            skills: { type: 'keyword' },
                            role: { type: 'keyword' }
                        }
                    }
                }
            });
            console.log('✅ Created "users" index in Elasticsearch');
        }

        esClient = client;
        isConnected = true;
    } catch (error) {
        if (!process.env.ELASTICSEARCH_NODE && process.env.NODE_ENV !== 'production') {
            console.log('📦 Elasticsearch not configured. Search sync is disabled for development.');
        } else {
            console.error('⚠️ Elasticsearch initialization failed. Is it running?', error.message);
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
    initElasticsearch
};