const mongoose = require('mongoose');
const { database } = require('../shared/config');
const logger = require('./logger');

const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_BASE_DELAY_MS = 1000;
const CONNECT_OPTIONS = {
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    connectTimeoutMS: 10000,
};
const SLOW_QUERY_OPS = [
    'find',
    'findOne',
    'findOneAndUpdate',
    'findOneAndDelete',
    'countDocuments',
    'updateOne',
    'updateMany',
    'deleteOne',
    'deleteMany',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SLOW_QUERY_PLUGIN_KEY = Symbol.for('alumni.slowQueryPluginAttached');

/**
 * Mongoose plugin that logs slow queries/aggregations without logging raw filter values (PII-safe).
 */
const createSlowQueryPlugin = (thresholdMs = database.slowQueryThresholdMs || 200) => (schema) => {
    const logIfSlow = (model, operation, startHr) => {
        if (!startHr) return;
        const durationMs = Math.round((Number(process.hrtime.bigint() - startHr) / 1e6) * 100) / 100;
        if (durationMs >= thresholdMs) {
            logger.warn('Slow MongoDB query', {
                model: model || 'unknown',
                operation,
                durationMs,
                thresholdMs,
            });
        }
    };

    for (const op of SLOW_QUERY_OPS) {
        schema.pre(op, function recordQueryStart() {
            this._slowQueryStartHr = process.hrtime.bigint();
        });
        schema.post(op, function reportSlowQuery() {
            logIfSlow(this.model?.modelName, op, this._slowQueryStartHr);
        });
    }

    schema.pre('aggregate', function recordAggStart() {
        this._slowQueryStartHr = process.hrtime.bigint();
    });
    schema.post('aggregate', function reportSlowAgg() {
        logIfSlow(this.model?.()?.modelName, 'aggregate', this._slowQueryStartHr);
    });
};

const attachSlowQueryLogging = (thresholdMs = database.slowQueryThresholdMs || 200) => {
    if (globalThis[SLOW_QUERY_PLUGIN_KEY]) return;
    globalThis[SLOW_QUERY_PLUGIN_KEY] = true;
    mongoose.plugin(createSlowQueryPlugin(thresholdMs));
};

const connectDB = async ({
    maxRetries = DEFAULT_MAX_RETRIES,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
} = {}) => {
    attachSlowQueryLogging();
    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
        try {
            const conn = await mongoose.connect(database.uri, CONNECT_OPTIONS);
            logger.info('MongoDB connected', { host: conn.connection.host });
            return conn;
        } catch (err) {
            logger.error('MongoDB connection error', {
                attempt,
                maxRetries,
                error: err.message,
            });
            if (attempt === maxRetries) {
                process.exit(1);
            }
            const delayMs = Math.min(baseDelayMs * (2 ** (attempt - 1)), 15000);
            await sleep(delayMs);
        }
    }
};

module.exports = connectDB;
module.exports.createSlowQueryPlugin = createSlowQueryPlugin;
module.exports.attachSlowQueryLogging = attachSlowQueryLogging;
