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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const connectDB = async ({
    maxRetries = DEFAULT_MAX_RETRIES,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
} = {}) => {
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
