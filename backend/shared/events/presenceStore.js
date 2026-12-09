'use strict';

const { getRedisClient } = require('../../config/redis');

const ONLINE_USERS_KEY = 'presence:online_users';
const USER_SOCKETS_PREFIX = 'presence:sockets:';
const PRESENCE_TTL_SEC = 24 * 60 * 60; // 24h safety TTL against ungraceful pod crashes

/**
 * Distributed Socket.IO user presence store backed by Redis Sets
 * with automatic in-memory Map fallback when Redis is unavailable.
 */
const createPresenceStore = () => {
    const localOnlineUsers = new Map(); // userId -> Set<socketId>
    const ownedSockets = new Map();     // socketId -> userId (owned by this process)

    const userSocketsKey = (userId) => `${USER_SOCKETS_PREFIX}${userId}`;

    const hasRedisSets = () => {
        const rc = getRedisClient();
        return rc && !rc.isDummy && typeof rc.sadd === 'function' ? rc : null;
    };

    const addLocal = (userId, socketId) => {
        if (!localOnlineUsers.has(userId)) {
            localOnlineUsers.set(userId, new Set());
        }
        localOnlineUsers.get(userId).add(socketId);
        return [...localOnlineUsers.keys()];
    };

    const removeLocal = (userId, socketId) => {
        const sockets = localOnlineUsers.get(userId);
        let wentOffline = false;
        if (sockets) {
            sockets.delete(socketId);
            if (sockets.size === 0) {
                localOnlineUsers.delete(userId);
                wentOffline = true;
            }
        }
        return {
            wentOffline,
            onlineUsers: [...localOnlineUsers.keys()],
        };
    };

    const addConnection = async (userId, socketId) => {
        ownedSockets.set(socketId, userId);
        const rc = hasRedisSets();
        if (!rc) {
            return addLocal(userId, socketId);
        }

        try {
            const key = userSocketsKey(userId);
            await rc.sadd(key, socketId);
            await rc.expire(key, PRESENCE_TTL_SEC);
            await rc.sadd(ONLINE_USERS_KEY, userId);
            return await rc.smembers(ONLINE_USERS_KEY);
        } catch (_) {
            return addLocal(userId, socketId);
        }
    };

    const removeConnection = async (userId, socketId) => {
        ownedSockets.delete(socketId);
        const rc = hasRedisSets();
        if (!rc) {
            return removeLocal(userId, socketId);
        }

        try {
            const key = userSocketsKey(userId);
            await rc.srem(key, socketId);
            const remaining = await rc.scard(key);
            let wentOffline = false;
            if (remaining === 0) {
                await rc.srem(ONLINE_USERS_KEY, userId);
                await rc.del(key);
                wentOffline = true;
            }
            const onlineUsers = await rc.smembers(ONLINE_USERS_KEY);
            return { wentOffline, onlineUsers };
        } catch (_) {
            return removeLocal(userId, socketId);
        }
    };

    const getOnlineUsers = async () => {
        const rc = hasRedisSets();
        if (!rc) {
            return [...localOnlineUsers.keys()];
        }
        try {
            return await rc.smembers(ONLINE_USERS_KEY);
        } catch (_) {
            return [...localOnlineUsers.keys()];
        }
    };

    const cleanupOwnedConnections = async () => {
        const entries = [...ownedSockets.entries()];
        for (const [socketId, userId] of entries) {
            await removeConnection(userId, socketId);
        }
    };

    return {
        addConnection,
        removeConnection,
        getOnlineUsers,
        cleanupOwnedConnections,
    };
};

module.exports = {
    ONLINE_USERS_KEY,
    USER_SOCKETS_PREFIX,
    createPresenceStore,
};
