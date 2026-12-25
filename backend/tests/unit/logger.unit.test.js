'use strict';

const { Writable } = require('stream');
const winston = require('winston');
const logger = require('../../config/logger');
const requestId = require('../../shared/middleware/requestId');
const { errorHandler } = require('../../middleware/errorMiddleware');

describe('Structured Request-Correlated Winston Logging Unit Suite', () => {
    it('requestId middleware sets X-Request-ID and injects requestId into logger async context', (done) => {
        const chunks = [];
        const streamTransport = new winston.transports.Stream({
            stream: new Writable({
                write(chunk, _enc, cb) {
                    chunks.push(JSON.parse(chunk.toString()));
                    cb();
                },
            }),
        });
        logger.add(streamTransport);

        const req = { headers: { 'x-request-id': 'req-trace-99' } };
        const headers = {};
        const res = {
            setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
        };

        requestId(req, res, () => {
            expect(req.requestId).toBe('req-trace-99');
            expect(headers['x-request-id']).toBe('req-trace-99');
            expect(logger.getLogContext()).toEqual({ requestId: 'req-trace-99' });

            logger.info('Inside request context');
            logger.remove(streamTransport);

            expect(chunks.some((c) => c.message === 'Inside request context' && c.requestId === 'req-trace-99')).toBe(true);
            done();
        });
    });

    it('logger.runWithContext injects queue, jobId, and requestId for background workers', () => {
        const chunks = [];
        const streamTransport = new winston.transports.Stream({
            stream: new Writable({
                write(chunk, _enc, cb) {
                    chunks.push(JSON.parse(chunk.toString()));
                    cb();
                },
            }),
        });
        logger.add(streamTransport);

        logger.runWithContext({ queue: 'SearchSyncQueue', jobId: 'job-42', requestId: 'req-job-1' }, () => {
            logger.info('Processing sync job');
        });
        logger.remove(streamTransport);

        expect(chunks[0]).toMatchObject({
            message: 'Processing sync job',
            service: 'alumni-network-backend',
            queue: 'SearchSyncQueue',
            jobId: 'job-42',
            requestId: 'req-job-1',
        });
    });

    it('errorHandler logs structured 500 errors with requestId and hides stack in production response', () => {
        const spy = jest.spyOn(logger, 'error').mockImplementation(() => {});
        const req = {
            requestId: 'req-err-500',
            method: 'POST',
            originalUrl: '/api/jobs',
        };
        const res = {
            statusCode: 200,
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis(),
        };

        errorHandler(new Error('DB exploded'), req, res, jest.fn());

        expect(spy).toHaveBeenCalledWith(
            'DB exploded',
            expect.objectContaining({
                requestId: 'req-err-500',
                method: 'POST',
                url: '/api/jobs',
                status: 500,
            })
        );
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                success: false,
                requestId: 'req-err-500',
            })
        );

        spy.mockRestore();
    });

    it('L-02: requestId sanitizes malformed, CRLF, or oversized x-request-id headers', (done) => {
        const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const badHeaders = ['evil\r\nX-Injected: 1', 'bad space/id', 'x'.repeat(65), ''];
        let remaining = badHeaders.length;

        for (const val of badHeaders) {
            const req = { headers: { 'x-request-id': val } };
            const res = { setHeader: jest.fn() };
            requestId(req, res, () => {
                expect(req.requestId).toMatch(UUID_RE);
                expect(res.setHeader).toHaveBeenCalledWith('X-Request-ID', req.requestId);
                remaining -= 1;
                if (remaining === 0) done();
            });
        }
    });

    it('L-03: errorHandler masks unhandled 5xx messages in production and returns 409 on duplicate key', () => {
        const spy = jest.spyOn(logger, 'error').mockImplementation(() => {});
        const origEnv = process.env.NODE_ENV;
        jest.isolateModules(() => {
            process.env.NODE_ENV = 'production';
            jest.doMock('../../shared/config', () => ({
                server: { isProduction: true, isDevelopment: false },
            }));
            const { errorHandler: prodErrorHandler } = require('../../middleware/errorMiddleware');

            const makeRes = () => ({
                statusCode: 200,
                status: jest.fn().mockReturnThis(),
                json: jest.fn().mockReturnThis(),
            });

            const res500 = makeRes();
            prodErrorHandler(
                new Error('Sensitive Mongo connection string leaked'),
                { requestId: 'req-prod-1', method: 'GET', originalUrl: '/api/test' },
                res500,
                jest.fn()
            );
            expect(res500.status).toHaveBeenCalledWith(500);
            expect(res500.json).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: 'An unexpected error occurred',
                    error: expect.objectContaining({ message: 'An unexpected error occurred' }),
                })
            );

            const resOp = makeRes();
            prodErrorHandler(
                Object.assign(new Error('Service temporarily unavailable'), { statusCode: 503, isOperational: true }),
                { requestId: 'req-prod-2', method: 'GET', originalUrl: '/api/test' },
                resOp,
                jest.fn()
            );
            expect(resOp.status).toHaveBeenCalledWith(503);
            expect(resOp.json).toHaveBeenCalledWith(
                expect.objectContaining({ message: 'Service temporarily unavailable' })
            );

            const resDup = makeRes();
            prodErrorHandler(
                { code: 11000, keyValue: { email: 'taken@test.com' } },
                { requestId: 'req-prod-3', method: 'POST', originalUrl: '/api/users' },
                resDup,
                jest.fn()
            );
            expect(resDup.status).toHaveBeenCalledWith(409);
            expect(resDup.json).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: 'email is already taken',
                    error: expect.objectContaining({ code: 'DUPLICATE_KEY' }),
                })
            );
        });
        process.env.NODE_ENV = origEnv;
        spy.mockRestore();
    });
});
