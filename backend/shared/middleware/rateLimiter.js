'use strict';

const rateLimit = require('express-rate-limit');
const { getRedisClient } = require('../../config/redis');
const logger = require('../../config/logger');

const createRateLimitHandler = (limiter, message) => (req, res, _next, options) => {
    const meta = {
        limiter,
        method: req.method,
        url: req.originalUrl || req.url,
        ip: req.ip,
    };
    if (typeof logger.security === 'function') {
        logger.security('RATE_LIMIT_EXCEEDED', meta);
    } else if (typeof logger.warn === 'function') {
        logger.warn('security.event', { event: 'RATE_LIMIT_EXCEEDED', ...meta });
    }
    return res.status(options.statusCode || 429).json(message);
};

const MAX_LOCAL_ENTRIES = 10000;
const INCR_PEXPIRE_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[1]))
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[1]))
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`;

/**
 * Distributed Redis Store for express-rate-limit v7
 * ────────────────────────────────────────────────
 * Uses an atomic Lua INCR + PEXPIRE script when Redis is live,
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

    _pruneLocal(now) {
        for (const [k, v] of this.localHits.entries()) {
            if (v.resetAt <= now) {
                this.localHits.delete(k);
            }
        }
        while (this.localHits.size >= MAX_LOCAL_ENTRIES) {
            const oldestKey = this.localHits.keys().next().value;
            if (oldestKey === undefined) break;
            this.localHits.delete(oldestKey);
        }
    }

    _incrementLocal(key) {
        const now = Date.now();
        const entry = this.localHits.get(key);
        if (!entry || entry.resetAt <= now) {
            if (this.localHits.size >= MAX_LOCAL_ENTRIES) {
                this._pruneLocal(now);
            }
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
            if (typeof rc.eval === 'function') {
                const res = await rc.eval(INCR_PEXPIRE_LUA, 1, redisKey, this.windowMs);
                const totalHits = Number(res?.[0] || 1);
                const ttlMs = Number(res?.[1] > 0 ? res[1] : this.windowMs);
                return {
                    totalHits,
                    resetTime: new Date(Date.now() + ttlMs),
                };
            }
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

/** Create the per-IP auth brute-force limiter (10 req/min) for sensitive public auth routes. */
const createAuthLimiter = () => {
    const body = { message: 'Too many login attempts. Please wait a minute and try again.' };
    return rateLimit({
        windowMs: 1 * 60 * 1000,
        max: 10,
        message: body,
        handler: createRateLimitHandler('auth', body),
        standardHeaders: true,
        legacyHeaders: false,
        store: new RedisRateLimitStore('rl:auth:'),
    });
};

/** Create per-IP payment order rate limiter (10 req / 15 min) for public order creation. */
const createPaymentLimiter = () => {
    const body = { message: 'Too many payment initialization requests. Please try again later.' };
    return rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 10,
        message: body,
        handler: createRateLimitHandler('payment', body),
        standardHeaders: true,
        legacyHeaders: false,
        store: new RedisRateLimitStore('rl:payment:'),
    });
};

/** Create per-IP Prometheus /metrics scrape limiter (60 req/min). */
const createMetricsLimiter = () => {
    const body = { message: 'Too many metrics requests.' };
    return rateLimit({
        windowMs: 1 * 60 * 1000,
        max: 60,
        message: body,
        handler: createRateLimitHandler('metrics', body),
        standardHeaders: true,
        legacyHeaders: false,
        store: new RedisRateLimitStore('rl:metrics:'),
    });
};

module.exports = {
    RedisRateLimitStore,
    createRateLimitHandler,
    createAuthLimiter,
    createPaymentLimiter,
    createMetricsLimiter,
};
