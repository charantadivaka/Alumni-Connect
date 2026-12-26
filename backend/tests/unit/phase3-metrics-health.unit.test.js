'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const mongoose = require('mongoose');
const logger = require('../../config/logger');
const {
    register,
    setBullmqQueueDepth,
    refreshBullmqQueueMetrics,
} = require('../../config/metrics');
const { createSlowQueryPlugin } = require('../../config/db');

describe('Phase 3 Metrics, Slow Query & Readiness Unit Suite (Tasks 11 & 12)', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('setBullmqQueueDepth and refreshBullmqQueueMetrics populate bullmq_queue_jobs gauges safely', async () => {
        setBullmqQueueDepth('EmailQueue', { waiting: 3, active: 1, failed: 2, delayed: 0 });
        const fakeQueue = {
            getJobCounts: jest.fn().mockResolvedValue({ waiting: 7, active: 2, failed: 1, delayed: 4 }),
        };
        const brokenQueue = {
            getJobCounts: jest.fn().mockRejectedValue(new Error('Redis down')),
        };

        const snapshots = await refreshBullmqQueueMetrics({
            EmailQueue: fakeQueue,
            SearchSyncQueue: brokenQueue,
        });

        expect(snapshots.EmailQueue).toEqual({ waiting: 7, active: 2, failed: 1, delayed: 4 });
        expect(snapshots.SearchSyncQueue).toBeUndefined();

        const metricsText = await register.metrics();
        expect(metricsText).toContain('bullmq_queue_jobs{queue="EmailQueue",state="waiting"} 7');
        expect(metricsText).toContain('bullmq_queue_jobs{queue="EmailQueue",state="failed"} 1');
    });

    it('createSlowQueryPlugin logs slow queries without leaking filter values', () => {
        const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
        const preHooks = {};
        const postHooks = {};
        const fakeSchema = {
            pre: (op, fn) => { preHooks[op] = fn; },
            post: (op, fn) => { postHooks[op] = fn; },
        };

        createSlowQueryPlugin(50)(fakeSchema);

        const slowCtx = {
            model: { modelName: 'User' },
            getFilter: () => ({ email: 'secret@college.edu' }),
        };
        slowCtx._slowQueryStartHr = process.hrtime.bigint() - BigInt(120_000_000);
        postHooks.find.call(slowCtx);

        expect(warnSpy).toHaveBeenCalledWith(
            'Slow MongoDB query',
            expect.objectContaining({
                model: 'User',
                operation: 'find',
                thresholdMs: 50,
            })
        );
        const loggedMeta = warnSpy.mock.calls[0][1];
        expect(loggedMeta.durationMs).toBeGreaterThanOrEqual(50);
        expect(JSON.stringify(loggedMeta)).not.toContain('secret@college.edu');

        warnSpy.mockClear();
        const fastCtx = { model: { modelName: 'User' } };
        preHooks.find.call(fastCtx);
        postHooks.find.call(fastCtx);
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('/api/health/ready reports elasticsearch and worker states without failing when ES is degraded', async () => {
        const readyFile = path.join(os.tmpdir(), 'worker.ready');
        const hadFile = fs.existsSync(readyFile);
        const prevContent = hadFile ? fs.readFileSync(readyFile, 'utf8') : null;
        const prevReadyState = mongoose.connection._readyState;

        try {
            fs.writeFileSync(
                readyFile,
                JSON.stringify({ pid: process.pid, updatedAt: new Date().toISOString() })
            );
            mongoose.connection._readyState = 1;

            const { app } = require('../../server');
            const res = await request(app).get('/api/health/ready');

            expect(res.status).toBe(200);
            expect(res.body.status).toBe('ready');
            expect(res.body.dependencies.mongodb).toBe('connected');
            expect(res.body.dependencies.elasticsearch).toBe('disabled');
            expect(res.body.dependencies.worker).toBe('connected');

            // Stale heartbeat reports stale while keeping readiness 200
            fs.writeFileSync(
                readyFile,
                JSON.stringify({ pid: process.pid, updatedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString() })
            );
            const staleRes = await request(app).get('/api/health/ready');
            expect(staleRes.status).toBe(200);
            expect(staleRes.body.dependencies.worker).toBe('stale');

            // Missing heartbeat reports external cleanly
            fs.unlinkSync(readyFile);
            const externalRes = await request(app).get('/api/health/ready');
            expect(externalRes.status).toBe(200);
            expect(externalRes.body.dependencies.worker).toBe('external');
        } finally {
            mongoose.connection._readyState = prevReadyState;
            if (hadFile) {
                fs.writeFileSync(readyFile, prevContent);
            } else if (fs.existsSync(readyFile)) {
                fs.unlinkSync(readyFile);
            }
        }
    });
});
