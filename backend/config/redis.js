let redisClient = null;
const { redis: redisConfig, server: serverConfig } = require('../shared/config');
const logger = require('./logger');

const createDummyClient = () => {
    return {
        get: async () => null,
        set: async () => null,
        setex: async () => null,
        del: async () => null,
        flushall: async () => null,
        pipeline: () => ({ del: () => {}, exec: async () => {} }),
        scanStream: () => {
            const EventEmitter = require('events');
            const e = new EventEmitter();
            process.nextTick(() => { e.emit('data', []); e.emit('end'); });
            return e;
        },
        isDummy: true
    };
};

try {
    const Redis = require('ioredis');
    const isProduction = serverConfig.isProduction;
    
    // If no REDIS_URL is provided in development, silently bypass to avoid ECONNREFUSED spam
    if (!redisConfig.url && !isProduction) {
        logger.info('Redis not configured; caching disabled for development');
        redisClient = createDummyClient();
    } else {
        let connectionAttempts = 0;
        const maxAttempts = isProduction ? 10 : 3;
        let fallbackTriggered = false;

        const fallbackToDummy = () => {
            if (fallbackTriggered) return;
            fallbackTriggered = true;
            logger.warn('Redis connection failed; caching will be bypassed');
            if (redisClient && typeof redisClient.disconnect === 'function') {
                try { redisClient.disconnect(); } catch (_) {}
            }
            redisClient = createDummyClient();
        };

        redisClient = new Redis(redisConfig.url || 'redis://localhost:6379', {
            maxRetriesPerRequest: null,
            enableReadyCheck: false,
            retryStrategy: (times) => {
                connectionAttempts = times;
                if (times > maxAttempts) {
                    fallbackToDummy();
                    return null;
                }
                return Math.min(times * 100, 2000);
            }
        });

        redisClient.on('error', (err) => {
            if (!fallbackTriggered) {
                logger.debug('Redis connection error', {
                    attempt: connectionAttempts,
                    maxAttempts,
                    error: err.message,
                });
            }
        });
        
        redisClient.on('connect', () => logger.info('Redis connected successfully'));
        globalThis[Symbol.for('alumni.redisClient')] = redisClient;
    }
} catch (e) {
    logger.warn('ioredis package not available; caching bypassed');
    redisClient = createDummyClient();
}

// ── Cache invalidation: delete all keys matching a glob pattern ───────────────
// Call this after any write operation that affects a cached endpoint.
// e.g. invalidatePattern('__express__:*:/api/jobs*') after job create/update/delete
//
// NOTE: Because the cache key is now user-scoped ('__express__:userId:url'),
// invalidation patterns must include a wildcard for the userId segment.
// Examples:
//   '__express__:*:/api/jobs*'          — invalidate jobs for ALL users
//   '__express__:*:/api/notifications*' — invalidate notifications for ALL users
//   '__express__:*:/api/match*'         — invalidate match for ALL users
const invalidatePattern = async (pattern) => {
    if (redisClient.isDummy) return;
    try {
        const pipeline = redisClient.pipeline();
        let count = 0;
        const stream = redisClient.scanStream({ match: pattern, count: 100 });
        stream.on('data', (keys) => {
            keys.forEach(key => { pipeline.del(key); count++; });
        });
        await new Promise((resolve, reject) => {
            stream.on('end', resolve);
            stream.on('error', reject);
        });
        if (count > 0) {
            await pipeline.exec();
            logger.debug('Redis cache invalidated', { count, pattern });
        }
    } catch (err) {
        logger.error('Redis invalidation error', { pattern, error: err.message });
    }
};

// ── Cache middleware for GET responses ────────────────────────────────────────
// Caches the JSON body AND any pagination headers (X-Total-Count, X-Total-Pages)
// together so that cache hits return the same response as a fresh DB query.
const cacheMiddleware = (durationInSeconds) => {
    return async (req, res, next) => {
        if (req.method !== 'GET') return next();
        if (redisClient.isDummy) return next(); // bypass when no Redis

        // Scope cache key by user ID so that private data (e.g. notifications)
        // is never served across different users. Public endpoints (no req.user)
        // get the literal string 'public' as the user segment.
        const userId = req.user?._id?.toString() ?? 'public';
        const key = `__express__:${userId}:${req.originalUrl || req.url}`;
        try {
            const cached = await redisClient.get(key);
            if (cached) {
                try { require('./metrics').recordCacheOutcome('hit'); } catch (_) {}
                const { body, headers } = JSON.parse(cached);
                // Restore pagination headers that controllers may have set
                if (headers) {
                    Object.entries(headers).forEach(([h, v]) => res.set(h, v));
                }
                return res.json(body);
            }
            try { require('./metrics').recordCacheOutcome('miss'); } catch (_) {}

            const originalJson = res.json.bind(res);
            res.json = (body) => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    // Capture pagination headers before they are flushed
                    const headers = {};
                    const totalCount = res.getHeader('X-Total-Count');
                    const totalPages = res.getHeader('X-Total-Pages');
                    if (totalCount !== undefined) headers['X-Total-Count'] = totalCount;
                    if (totalPages !== undefined) headers['X-Total-Pages'] = totalPages;

                    redisClient
                        .setex(key, durationInSeconds, JSON.stringify({ body, headers }))
                        .catch(() => {});
                }
                return originalJson(body);
            };
            next();
        } catch (_) {
            next();
        }
    };
};

const getRedisClient = () => redisClient;

/**
 * Create a dedicated ioredis connection (duplicate) for blocking consumers
 * such as BullMQ Workers so BZPOPMIN never stalls sibling commands.
 */
const createDedicatedRedisConnection = () => {
    const client = getRedisClient();
    if (!client || client.isDummy || typeof client.duplicate !== 'function') {
        return null;
    }
    try {
        return client.duplicate({
            maxRetriesPerRequest: null,
            enableReadyCheck: false,
        });
    } catch (_) {
        return null;
    }
};

module.exports = {
    get redisClient() { return redisClient; },
    getRedisClient,
    createDedicatedRedisConnection,
    cacheMiddleware,
    invalidatePattern,
};
