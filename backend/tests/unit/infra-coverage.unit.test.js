'use strict';

const EventEmitter = require('events');

const makeRes = () => {
    const headers = {};
    const res = {
        statusCode: 200,
        headers,
        set: jest.fn((k, v) => { headers[k] = v; }),
        getHeader: jest.fn((k) => headers[k]),
        status: jest.fn(function (code) { this.statusCode = code; return this; }),
        json: jest.fn(function (body) { this._body = body; return this; }),
    };
    return res;
};

describe('Task 27: Core Infrastructure Coverage Unit Suite', () => {
    afterEach(() => {
        jest.resetModules();
        jest.restoreAllMocks();
        jest.clearAllMocks();
    });

    describe('config/redis.js', () => {
        it('exercises dummy client fallback when REDIS_URL is unset in dev', async () => {
            jest.doMock('../../shared/config', () => ({
                redis: { url: null },
                server: { isProduction: false },
            }));
            jest.doMock('../../config/logger', () => ({
                info: jest.fn(),
                warn: jest.fn(),
                error: jest.fn(),
                debug: jest.fn(),
            }));

            const redis = require('../../config/redis');
            const client = redis.getRedisClient();
            expect(client.isDummy).toBe(true);
            await expect(client.get('k')).resolves.toBeNull();
            await expect(client.set('k', 'v')).resolves.toBeNull();
            await expect(client.setex('k', 10, 'v')).resolves.toBeNull();
            await expect(client.del('k')).resolves.toBeNull();
            await expect(client.flushall()).resolves.toBeNull();
            expect(redis.createDedicatedRedisConnection()).toBeNull();

            const chunks = [];
            await new Promise((resolve) => {
                const stream = client.scanStream();
                stream.on('data', (d) => chunks.push(d));
                stream.on('end', resolve);
            });
            expect(chunks).toEqual([[]]);

            await expect(redis.invalidatePattern('__express__:*')).resolves.toBeUndefined();

            const next = jest.fn();
            await redis.cacheMiddleware(60)({ method: 'GET' }, makeRes(), next);
            expect(next).toHaveBeenCalledTimes(1);
        });

        it('exercises live Redis caching (HIT/MISS/error), invalidation, dedicated conn, and retry fallback', async () => {
            const deletedKeys = [];
            let savedOptions = null;
            let emitterInstance = null;

            class FakeRedis extends EventEmitter {
                constructor(_url, opts) {
                    super();
                    savedOptions = opts;
                    emitterInstance = this;
                    this.get = jest.fn();
                    this.setex = jest.fn().mockResolvedValue('OK');
                    this.disconnect = jest.fn();
                    this.duplicate = jest.fn(() => ({ isDup: true }));
                    this.pipeline = jest.fn(() => ({
                        del: (k) => deletedKeys.push(k),
                        exec: jest.fn().mockResolvedValue([]),
                    }));
                    this.scanStream = jest.fn(() => {
                        const s = new EventEmitter();
                        process.nextTick(() => {
                            s.emit('data', ['k1', 'k2']);
                            s.emit('end');
                        });
                        return s;
                    });
                }
            }

            const mockMetrics = { recordCacheOutcome: jest.fn() };
            const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
            jest.doMock('ioredis', () => FakeRedis);
            jest.doMock('../../shared/config', () => ({
                redis: { url: 'redis://localhost:6379' },
                server: { isProduction: false },
            }));
            jest.doMock('../../config/metrics', () => mockMetrics);
            jest.doMock('../../config/logger', () => mockLogger);

            const redis = require('../../config/redis');
            const client = redis.getRedisClient();
            expect(client.isDummy).toBeUndefined();

            // Emit error + connect events
            emitterInstance.emit('error', new Error('transient'));
            emitterInstance.emit('connect');
            expect(mockLogger.info).toHaveBeenCalledWith('Redis connected successfully');

            // Dedicated duplicate connection
            expect(redis.createDedicatedRedisConnection()).toEqual({ isDup: true });
            client.duplicate.mockImplementationOnce(() => { throw new Error('dup fail'); });
            expect(redis.createDedicatedRedisConnection()).toBeNull();

            // invalidatePattern success
            await redis.invalidatePattern('__express__:*:/api/jobs*');
            expect(deletedKeys).toEqual(['k1', 'k2']);

            // invalidatePattern error branch
            client.scanStream.mockImplementationOnce(() => { throw new Error('scan fail'); });
            await redis.invalidatePattern('__express__:*');
            expect(mockLogger.error).toHaveBeenCalledWith(
                'Redis invalidation error',
                expect.objectContaining({ error: 'scan fail' })
            );

            // cacheMiddleware non-GET bypass
            const mw = redis.cacheMiddleware(30);
            const nextNonGet = jest.fn();
            await mw({ method: 'POST' }, makeRes(), nextNonGet);
            expect(nextNonGet).toHaveBeenCalledTimes(1);

            // cacheMiddleware HIT restores pagination headers
            client.get.mockResolvedValueOnce(
                JSON.stringify({ body: { ok: true }, headers: { 'X-Total-Count': '42', 'X-Total-Pages': '3' } })
            );
            const hitRes = makeRes();
            await mw({ method: 'GET', originalUrl: '/api/jobs', user: { _id: 'u1' } }, hitRes, jest.fn());
            expect(hitRes.set).toHaveBeenCalledWith('X-Total-Count', '42');
            expect(hitRes.json).toHaveBeenCalledWith({ ok: true });
            expect(mockMetrics.recordCacheOutcome).toHaveBeenCalledWith('hit');

            // cacheMiddleware MISS captures response + pagination headers
            client.get.mockResolvedValueOnce(null);
            const missRes = makeRes();
            missRes.set('X-Total-Count', '5');
            missRes.set('X-Total-Pages', '1');
            await mw({ method: 'GET', originalUrl: '/api/jobs' }, missRes, () => {
                missRes.json({ items: [1, 2] });
            });
            expect(mockMetrics.recordCacheOutcome).toHaveBeenCalledWith('miss');
            expect(client.setex).toHaveBeenCalledWith(
                '__express__:public:/api/jobs',
                30,
                expect.stringContaining('"X-Total-Count":"5"')
            );

            // cacheMiddleware Redis error falls through cleanly
            client.get.mockRejectedValueOnce(new Error('redis timeout'));
            const nextErr = jest.fn();
            await mw({ method: 'GET', originalUrl: '/api/jobs' }, makeRes(), nextErr);
            expect(nextErr).toHaveBeenCalledTimes(1);

            // retryStrategy backs off and falls back to dummy after maxAttempts (3 in dev)
            expect(savedOptions.retryStrategy(1)).toBe(100);
            expect(savedOptions.retryStrategy(4)).toBeNull();
            expect(redis.getRedisClient().isDummy).toBe(true);
        });
    });

    describe('config/elasticsearch.js', () => {
        it('creates indices when missing, updates mappings when present, and handles errors', async () => {
            const exists = jest.fn();
            const create = jest.fn().mockResolvedValue({});
            const putMapping = jest.fn().mockResolvedValue({});
            const ping = jest.fn().mockResolvedValue(true);

            jest.doMock('../../shared/config', () => ({
                elasticsearch: { node: 'http://localhost:9200', apiKey: 'ak_1' },
                server: { nodeEnv: 'test', isProduction: false },
            }));
            jest.doMock('@elastic/elasticsearch', () => ({
                Client: jest.fn(() => ({ ping, indices: { exists, create, putMapping } })),
            }));
            jest.doMock('../../config/logger', () => ({
                info: jest.fn(),
                warn: jest.fn(),
                error: jest.fn(),
            }));

            const es = require('../../config/elasticsearch');

            // Case 1: indices missing -> create
            exists.mockResolvedValue(false);
            await es.initElasticsearch();
            expect(create).toHaveBeenCalledTimes(2);
            expect(es.getEsClient()).not.toBeNull();
            expect(es.esClient).not.toBeNull();

            // Case 2: indices exist -> putMapping (one succeeds, one warns)
            exists.mockResolvedValue(true);
            putMapping.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('mapping conflict'));
            await es.initElasticsearch();
            expect(putMapping).toHaveBeenCalledTimes(2);

            // Case 3: ping fails -> disconnected
            ping.mockRejectedValueOnce(new Error('ES unreachable'));
            await es.initElasticsearch();
            expect(es.getEsClient()).toBeNull();
        });
    });

    describe('config/db.js slow-query plugin', () => {
        it('logs slow aggregations and attaches global plugin idempotently', () => {
            const freshLogger = require('../../config/logger');
            const warnSpy = jest.spyOn(freshLogger, 'warn').mockImplementation(() => {});
            const freshMongoose = require('mongoose');
            const { createSlowQueryPlugin, attachSlowQueryLogging } = require('../../config/db');
            const pre = {};
            const post = {};
            createSlowQueryPlugin(10)({
                pre: (op, fn) => { pre[op] = fn; },
                post: (op, fn) => { post[op] = fn; },
            });

            const aggCtx = { model: () => ({ modelName: 'Job' }) };
            pre.aggregate.call(aggCtx);
            aggCtx._slowQueryStartHr = process.hrtime.bigint() - BigInt(50_000_000);
            post.aggregate.call(aggCtx);
            expect(warnSpy).toHaveBeenCalledWith(
                'Slow MongoDB query',
                expect.objectContaining({ model: 'Job', operation: 'aggregate' })
            );

            const pluginSpy = jest.spyOn(freshMongoose, 'plugin');
            const key = Symbol.for('alumni.slowQueryPluginAttached');
            const prev = globalThis[key];
            globalThis[key] = false;
            attachSlowQueryLogging(100);
            attachSlowQueryLogging(100);
            expect(pluginSpy).toHaveBeenCalledTimes(1);
            globalThis[key] = prev;
        });
    });

    describe('middleware/errorMiddleware.js', () => {
        it('maps ValidationError, CastError, duplicate collegeRollNumber, JWT errors, and captures 500s', () => {
            const freshLogger = require('../../config/logger');
            const sentry = require('../../config/sentry');
            const captureSpy = jest.spyOn(sentry, 'captureException').mockImplementation(() => null);
            const errSpy = jest.spyOn(freshLogger, 'error').mockImplementation(() => {});
            const { errorHandler } = require('../../middleware/errorMiddleware');
            const req = { requestId: 'req-e1', method: 'POST', originalUrl: '/api/test' };

            const rVal = makeRes();
            errorHandler(
                { name: 'ValidationError', errors: { name: { path: 'name', message: 'Required' } } },
                req, rVal, jest.fn()
            );
            expect(rVal.status).toHaveBeenCalledWith(400);
            expect(rVal._body.error.code).toBe('VALIDATION_ERROR');
            expect(rVal._body.error.details).toEqual([{ field: 'name', message: 'Required' }]);

            const rCast = makeRes();
            errorHandler({ name: 'CastError', path: 'id', value: 'bad' }, req, rCast, jest.fn());
            expect(rCast.status).toHaveBeenCalledWith(400);
            expect(rCast._body.error.code).toBe('INVALID_ID');

            const rRoll = makeRes();
            errorHandler({ code: 11000, keyValue: { collegeRollNumber: '21CS001' } }, req, rRoll, jest.fn());
            expect(rRoll.status).toHaveBeenCalledWith(409);
            expect(rRoll._body.message).toMatch(/Roll number already registered/i);

            const rJwt = makeRes();
            errorHandler({ name: 'JsonWebTokenError' }, req, rJwt, jest.fn());
            expect(rJwt.status).toHaveBeenCalledWith(401);
            expect(rJwt._body.error.code).toBe('INVALID_TOKEN');

            const rExp = makeRes();
            errorHandler({ name: 'TokenExpiredError' }, req, rExp, jest.fn());
            expect(rExp.status).toHaveBeenCalledWith(401);
            expect(rExp._body.error.code).toBe('TOKEN_EXPIRED');

            const rOp = makeRes();
            errorHandler(
                { statusCode: 422, isOperational: true, code: 'BAD_INPUT', message: 'Invalid', details: [{ field: 'x' }] },
                req, rOp, jest.fn()
            );
            expect(rOp.status).toHaveBeenCalledWith(422);
            expect(rOp._body.error.details).toEqual([{ field: 'x' }]);

            const r500 = makeRes();
            const boom = new Error('Crash');
            errorHandler(boom, req, r500, jest.fn());
            expect(r500.status).toHaveBeenCalledWith(500);
            expect(errSpy).toHaveBeenCalled();
            expect(captureSpy).toHaveBeenCalledWith(boom, expect.objectContaining({ requestId: 'req-e1' }));
        });
    });
});
