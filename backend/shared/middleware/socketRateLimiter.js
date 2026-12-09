'use strict';

const { getRedisClient } = require('../../config/redis');

const DEFAULT_SOCKET_LIMITS = {
    call_user:         { max: 5,   windowMs: 60 * 1000, scope: 'user' },
    send_message:      { max: 30,  windowMs: 60 * 1000, scope: 'user' },
    ice_candidate:     { max: 120, windowMs: 10 * 1000, scope: 'socket' },
    renegotiate_offer: { max: 10,  windowMs: 60 * 1000, scope: 'socket' },
    typing:            { max: 30,  windowMs: 10 * 1000, scope: 'socket' },
};

/**
 * Per-event Socket.io rate limiter backed by Redis with an automatic
 * bounded in-memory fallback when Redis is disabled or unreachable.
 */
const createSocketRateLimiter = (customLimits = {}) => {
    const limits = { ...DEFAULT_SOCKET_LIMITS, ...customLimits };
    const localHits = new Map(); // key -> { count, resetAt }

    const pruneExpired = (now) => {
        if (localHits.size < 2000) return;
        for (const [k, v] of localHits.entries()) {
            if (v.resetAt <= now) localHits.delete(k);
        }
    };

    const consumeLocal = (key, rule) => {
        const now = Date.now();
        pruneExpired(now);

        const entry = localHits.get(key);
        if (!entry || entry.resetAt <= now) {
            const resetAt = now + rule.windowMs;
            localHits.set(key, { count: 1, resetAt });
            return {
                allowed: true,
                remaining: Math.max(0, rule.max - 1),
                retryAfterMs: 0,
            };
        }

        entry.count += 1;
        if (entry.count > rule.max) {
            return {
                allowed: false,
                remaining: 0,
                retryAfterMs: Math.max(1, entry.resetAt - now),
            };
        }

        return {
            allowed: true,
            remaining: Math.max(0, rule.max - entry.count),
            retryAfterMs: 0,
        };
    };

    const buildKey = (eventName, rule, { userId, socketId }) => {
        const subject = rule.scope === 'socket' ? socketId : (userId || socketId);
        return `rl:socket:${eventName}:${subject}`;
    };

    const consume = async (eventName, { userId, socketId } = {}) => {
        const rule = limits[eventName];
        if (!rule) {
            return { allowed: true, remaining: Infinity, retryAfterMs: 0 };
        }

        const key = buildKey(eventName, rule, { userId, socketId });
        const rc = getRedisClient();

        if (!rc || rc.isDummy) {
            return consumeLocal(key, rule);
        }

        try {
            const count = await rc.incr(key);
            let ttlMs = await rc.pttl(key);
            if (count === 1 || ttlMs < 0) {
                await rc.pexpire(key, rule.windowMs);
                ttlMs = rule.windowMs;
            }
            if (count > rule.max) {
                return {
                    allowed: false,
                    remaining: 0,
                    retryAfterMs: Math.max(1, ttlMs),
                };
            }
            return {
                allowed: true,
                remaining: Math.max(0, rule.max - count),
                retryAfterMs: 0,
            };
        } catch (_) {
            return consumeLocal(key, rule);
        }
    };

    const clearSocket = (socketId) => {
        if (!socketId) return;
        const suffix = `:${socketId}`;
        for (const key of localHits.keys()) {
            if (key.endsWith(suffix)) {
                localHits.delete(key);
            }
        }
    };

    return { consume, clearSocket, limits };
};

module.exports = {
    DEFAULT_SOCKET_LIMITS,
    createSocketRateLimiter,
};
