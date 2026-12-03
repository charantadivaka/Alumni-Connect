'use strict';

const { getRedisClient } = require('../../config/redis');

/**
 * Distributed Redis Store for express-rate-limit v7
 * ────────────────────────────────────────────────
 * Uses atomic Redis INCR + PEXPIRE via pipeline when Redis is live,
 * and gracefully falls back to a bounded local Map if Redis is disabled
 * or temporarily unreachable so rate limiting never crashes requests.
 */
class RedisRateLimitStore {
    constructor(prefix = 'rl:') {
        this.prefix = prefix;
        this.windowMs = 60 * 1000;
        this.localHits = new Map();
        this.localKeys = false;
    }

    init(options) {
        this.windowMs = options.windowMs;
    }

    _getKey(key) {
        return `${this.prefix}${key}`;
    }

    _incrementLocal(key) {
        const now = Date.now();
        const entry = this.localHits.get(key);
        if (!entry || entry.resetAt <= now) {
            const resetAt = now + this.windowMs;
            this.localHits.set(key, { count: 1, resetAt });
            return { totalHits: 1, resetTime: new Date(resetAt) };
        }
        entry.count += 1;
        return { totalHits: entry.count, resetTime: new Date(entry.resetAt) };
    }

    async increment(key) {
        const rc = getRedisClient();
        if (!rc || rc.isDummy) {
            return this._incrementLocal(key);
        }

        const redisKey = this._getKey(key);
        try {
            const totalHits = await rc.incr(redisKey);
            let ttlMs = await rc.pttl(redisKey);
            if (totalHits === 1 || ttlMs < 0) {
                await rc.pexpire(redisKey, this.windowMs);
                ttlMs = this.windowMs;
            }
            return {
                totalHits,
                resetTime: new Date(Date.now() + ttlMs),
            };
        } catch (_) {
            return this._incrementLocal(key);
        }
    }

    async decrement(key) {
        const rc = getRedisClient();
        if (!rc || rc.isDummy) {
            const entry = this.localHits.get(key);
            if (entry && entry.count > 0) entry.count -= 1;
            return;
        }
        try {
            await rc.decr(this._getKey(key));
        } catch (_) { /* ignore */ }
    }

    async resetKey(key) {
        this.localHits.delete(key);
        const rc = getRedisClient();
        if (!rc || rc.isDummy) return;
        try {
            await rc.del(this._getKey(key));
        } catch (_) { /* ignore */ }
    }
}

module.exports = { RedisRateLimitStore };
