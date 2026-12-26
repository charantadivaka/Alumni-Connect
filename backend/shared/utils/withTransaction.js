'use strict';

const mongoose = require('mongoose');
const logger = require('../../config/logger');

let standaloneWarned = false;

const isStandaloneTransactionError = (err) => {
    if (!err) return false;
    if (err.code === 20 || err.codeName === 'IllegalOperation') return true;
    const msg = String(err.message || '');
    return /replica set|transactions are not supported|retryable writes|mongos/i.test(msg);
};

const isStandaloneTopology = () => {
    const type = mongoose.connection?.client?.topology?.description?.type;
    return type === 'Single';
};

/** Build `{ session }` only when a live transaction session is active. */
const sessionOpts = (session) => (session ? { session } : undefined);

/**
 * Execute `fn(session)` inside a MongoDB ACID transaction when supported (Atlas / replica set).
 * Gracefully falls back to non-transactional execution on standalone dev/test instances.
 */
const withTransaction = async (fn, { label = 'db.transaction' } = {}) => {
    const canStartSession =
        typeof mongoose.startSession === 'function' &&
        mongoose.connection?.readyState === 1;

    if (!canStartSession || isStandaloneTopology()) {
        if (canStartSession && !standaloneWarned) {
            standaloneWarned = true;
            logger.warn('[Transaction] MongoDB is running standalone (no replica set); running without transaction', {
                label,
            });
        }
        return fn(null);
    }

    let session = null;
    try {
        session = await mongoose.startSession();
        let result;
        await session.withTransaction(async () => {
            result = await fn(session);
        });
        return result;
    } catch (err) {
        if (isStandaloneTransactionError(err)) {
            if (!standaloneWarned) {
                standaloneWarned = true;
                logger.warn('[Transaction] MongoDB does not support transactions (standalone); running without transaction', {
                    label,
                });
            }
            return fn(null);
        }
        throw err;
    } finally {
        if (session && typeof session.endSession === 'function') {
            await session.endSession().catch(() => {});
        }
    }
};

module.exports = {
    withTransaction,
    sessionOpts,
    isStandaloneTransactionError,
};
