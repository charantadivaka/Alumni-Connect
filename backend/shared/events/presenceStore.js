'use strict';

const { getRedisClient } = require('../../config/redis');

const ONLINE_USERS_KEY = 'presence:online_users';
const USER_SOCKETS_PREFIX = 'presence:sockets:';
const SCOPE_ONLINE_PREFIX = 'presence:scope:';
const PRESENCE_TTL_SEC = 24 * 60 * 60; // 24h safety TTL against ungraceful pod crashes

/**
 * Distributed Socket.IO user presence store backed by Redis Sets
 * with automatic in-memory Map fallback when Redis is unavailable.
 * Supports optional scope keys (e.g. collegeId) so presence is tenant-isolated.
 */
const createPresenceStore = () => {
    const localOnlineUsers = new Map(); // userId -> Set<socketId>
    const localScopeUsers = new Map();  // scopeKey -> Map<userId, Set<socketId>>
    const ownedSockets = new Map();     // socketId -> { userId, scopeKey }
    const knownScopes = new Set();

    const userSocketsKey = (userId) => `${USER_SOCKETS_PREFIX}${userId}`;
    const scopeOnlineKey = (scopeKey) => `${SCOPE_ONLINE_PREFIX}${scopeKey}`;

    const hasRedisSets = () => {
        const rc = getRedisClient();
        return rc && !rc.isDummy && typeof rc.sadd === 'function' ? rc : null;
    };

    const getLocalScopeMap = (scopeKey) => {
        if (!localScopeUsers.has(scopeKey)) {
            localScopeUsers.set(scopeKey, new Map());
        }
        return localScopeUsers.get(scopeKey);
    };

    const addLocal = (userId, socketId, scopeKey = null) => {
        const existed = localOnlineUsers.has(userId) && localOnlineUsers.get(userId).size > 0;
        if (!localOnlineUsers.has(userId)) {
            localOnlineUsers.set(userId, new Set());
        }
        localOnlineUsers.get(userId).add(socketId);

        if (scopeKey) {
            knownScopes.add(scopeKey);
            const scopeMap = getLocalScopeMap(scopeKey);
            const scopeExisted = scopeMap.has(userId) && scopeMap.get(userId).size > 0;
            if (!scopeMap.has(userId)) scopeMap.set(userId, new Set());
            scopeMap.get(userId).add(socketId);
            return {
                becameOnline: !scopeExisted,
                onlineUsers: [...scopeMap.keys()],
            };
        }

        return {
            becameOnline: !existed,
            onlineUsers: [...localOnlineUsers.keys()],
        };
    };

    const removeLocal = (userId, socketId, scopeKey = null) => {
        const sockets = localOnlineUsers.get(userId);
        let wentOffline = false;
        if (sockets) {
            sockets.delete(socketId);
            if (sockets.size === 0) {
                localOnlineUsers.delete(userId);
                wentOffline = true;
            }
        }

        if (scopeKey) {
            const scopeMap = localScopeUsers.get(scopeKey);
            let scopeWentOffline = false;
            if (scopeMap) {
                const scopedSockets = scopeMap.get(userId);
                if (scopedSockets) {
                    scopedSockets.delete(socketId);
                    if (scopedSockets.size === 0) {
                        scopeMap.delete(userId);
                        scopeWentOffline = true;
                    }
                }
                if (scopeMap.size === 0) {
                    localScopeUsers.delete(scopeKey);
                }
            }
            return {
                wentOffline: scopeWentOffline,
                onlineUsers: scopeMap ? [...scopeMap.keys()] : [],
            };
        }

        return {
            wentOffline,
            onlineUsers: [...localOnlineUsers.keys()],
        };
    };

    const markSocketOnline = async (userId, socketId, scopeKey = null) => {
        ownedSockets.set(socketId, { userId, scopeKey });
        if (scopeKey) knownScopes.add(scopeKey);

        const rc = hasRedisSets();
        if (!rc) {
            return addLocal(userId, socketId, scopeKey);
        }

        try {
            const key = userSocketsKey(userId);
            const prevCount = typeof rc.scard === 'function' ? await rc.scard(key) : 0;
            await rc.sadd(key, socketId);
            await rc.expire(key, PRESENCE_TTL_SEC);
            await rc.sadd(ONLINE_USERS_KEY, userId);

            if (scopeKey) {
                const sKey = scopeOnlineKey(scopeKey);
                await rc.sadd(sKey, userId);
                await rc.expire(sKey, PRESENCE_TTL_SEC);
                const scopedUsers = await rc.smembers(sKey);
                return {
                    becameOnline: prevCount === 0,
                    onlineUsers: scopedUsers,
                };
            }

            const onlineUsers = await rc.smembers(ONLINE_USERS_KEY);
            return {
                becameOnline: prevCount === 0,
                onlineUsers,
            };
        } catch (_) {
            return addLocal(userId, socketId, scopeKey);
        }
    };

    const addConnection = async (userId, socketId, scopeKey = null) => {
        const { onlineUsers } = await markSocketOnline(userId, socketId, scopeKey);
        return onlineUsers;
    };

    const removeConnection = async (userId, socketId, scopeKey = null) => {
        const stored = ownedSockets.get(socketId);
        const resolvedScope = scopeKey ?? stored?.scopeKey ?? null;
        ownedSockets.delete(socketId);

        const rc = hasRedisSets();
        if (!rc) {
            return removeLocal(userId, socketId, resolvedScope);
        }

        try {
            const key = userSocketsKey(userId);
            await rc.srem(key, socketId);
            const remaining = await rc.scard(key);
            let wentOffline = false;
            if (remaining === 0) {
                await rc.srem(ONLINE_USERS_KEY, userId);
                if (resolvedScope) {
                    await rc.srem(scopeOnlineKey(resolvedScope), userId);
                }
                await rc.del(key);
                wentOffline = true;
            }
            const onlineUsers = resolvedScope
                ? await rc.smembers(scopeOnlineKey(resolvedScope))
                : await rc.smembers(ONLINE_USERS_KEY);
            return { wentOffline, onlineUsers };
        } catch (_) {
            return removeLocal(userId, socketId, resolvedScope);
        }
    };

    const getOnlineUsers = async (scopeKey = null) => {
        const rc = hasRedisSets();
        if (!rc) {
            if (scopeKey) {
                const scopeMap = localScopeUsers.get(scopeKey);
                return scopeMap ? [...scopeMap.keys()] : [];
            }
            return [...localOnlineUsers.keys()];
        }
        try {
            return await rc.smembers(scopeKey ? scopeOnlineKey(scopeKey) : ONLINE_USERS_KEY);
        } catch (_) {
            if (scopeKey) {
                const scopeMap = localScopeUsers.get(scopeKey);
                return scopeMap ? [...scopeMap.keys()] : [];
            }
            return [...localOnlineUsers.keys()];
        }
    };

    /** Remove ghost online user IDs whose per-user socket sets expired/emptied after a crash. */
    const pruneStaleOnlineUsers = async () => {
        const rc = hasRedisSets();
        if (!rc || typeof rc.scard !== 'function' || typeof rc.srem !== 'function') return [];
        try {
            const members = await rc.smembers(ONLINE_USERS_KEY);
            const pruned = [];
            for (const uid of members) {
                const count = await rc.scard(userSocketsKey(uid));
                if (count === 0) {
                    await rc.srem(ONLINE_USERS_KEY, uid);
                    for (const scopeKey of knownScopes) {
                        await rc.srem(scopeOnlineKey(scopeKey), uid);
                    }
                    pruned.push(uid);
                }
            }
            return pruned;
        } catch (_) {
            return [];
        }
    };

    const cleanupOwnedConnections = async () => {
        const entries = [...ownedSockets.entries()];
        for (const [socketId, entry] of entries) {
            await removeConnection(entry.userId, socketId, entry.scopeKey);
        }
    };

    return {
        addConnection,
        markSocketOnline,
        removeConnection,
        getOnlineUsers,
        pruneStaleOnlineUsers,
        cleanupOwnedConnections,
    };
};

module.exports = {
    ONLINE_USERS_KEY,
    USER_SOCKETS_PREFIX,
    SCOPE_ONLINE_PREFIX,
    createPresenceStore,
};
