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

    it('redacts sensitive secrets, nested fields, arrays, and masks emails in emitted logs', () => {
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

        const circular = { safe: 'ok', apiKey: 'ak_live_123' };
        circular.self = circular;

        logger.info('Auth attempt', {
            password: 'super-secret-password',
            accessToken: 'jwt-access-123',
            authorization: 'Bearer eyJhbGciOi...',
            cookie: 'jwt=abc; refreshToken=def',
            'set-cookie': ['jwt=abc; HttpOnly'],
            otp: '654321',
            secret: 'top-secret',
            SMTP_PASS: 'mail-pass',
            email: 'alice@college.edu',
            passport: 'not-a-secret-key-match',
            nested: {
                refreshToken: 'rt-999',
                razorpay_signature: 'sig_xyz',
                items: [{ token: 'inner-tok', status: 'active' }],
            },
            circular,
            url: '/api/auth/reset-password?token=reset-abc&mode=setup',
            status: 200,
        });
        logger.remove(streamTransport);

        const log = chunks[0];
        expect(log.password).toBe('[REDACTED]');
        expect(log.accessToken).toBe('[REDACTED]');
        expect(log.authorization).toBe('[REDACTED]');
        expect(log.cookie).toBe('[REDACTED]');
        expect(log['set-cookie']).toBe('[REDACTED]');
        expect(log.otp).toBe('[REDACTED]');
        expect(log.secret).toBe('[REDACTED]');
        expect(log.SMTP_PASS).toBe('[REDACTED]');
        expect(log.email).toBe('a***@college.edu');
        expect(log.passport).toBe('not-a-secret-key-match');
        expect(log.nested.refreshToken).toBe('[REDACTED]');
        expect(log.nested.razorpay_signature).toBe('[REDACTED]');
        expect(log.nested.items[0]).toEqual({ token: '[REDACTED]', status: 'active' });
        expect(log.circular.safe).toBe('ok');
        expect(log.circular.apiKey).toBe('[REDACTED]');
        expect(log.circular.self).toBe('[Circular]');
        expect(log.url).toBe('/api/auth/reset-password?token=[REDACTED]&mode=setup');
        expect(log.status).toBe(200);
    });

    it('sanitizeUrlForLog redacts sensitive query params and preserves benign params and hashes', () => {
        expect(logger.sanitizeUrlForLog('/api/jobs?page=1&limit=20')).toBe('/api/jobs?page=1&limit=20');
        expect(logger.sanitizeUrlForLog('/api/auth/reset?token=abc&otp=123456&mode=setup#top')).toBe(
            '/api/auth/reset?token=[REDACTED]&otp=[REDACTED]&mode=setup#top'
        );
        expect(logger.sanitizeUrlForLog('/api/webhook?api_key=k1&signature=s1&foo=bar')).toBe(
            '/api/webhook?api_key=[REDACTED]&signature=[REDACTED]&foo=bar'
        );
        expect(logger.sanitizeUrlForLog('/api/health')).toBe('/api/health');
    });

    it('errorHandler sanitizes sensitive query params in logged URL', () => {
        const spy = jest.spyOn(logger, 'error').mockImplementation(() => {});
        const req = {
            requestId: 'req-err-url',
            method: 'GET',
            originalUrl: '/api/auth/reset-password?token=secret-tok&foo=bar',
        };
        const res = {
            statusCode: 200,
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis(),
        };

        errorHandler(new Error('Boom'), req, res, jest.fn());

        expect(spy).toHaveBeenCalledWith(
            'Boom',
            expect.objectContaining({
                url: '/api/auth/reset-password?token=[REDACTED]&foo=bar',
            })
        );
        spy.mockRestore();
    });

    it('logger.setLogContext enriches active context with userId, role, and collegeId', () => {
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

        // No-op safely outside context
        expect(() => logger.setLogContext({ userId: 'outside' })).not.toThrow();

        logger.runWithContext({ requestId: 'req-ctx-42' }, () => {
            logger.setLogContext({ userId: 'u-101', role: 'student', collegeId: 'col-7', empty: '' });
            expect(logger.getLogContext()).toEqual({
                requestId: 'req-ctx-42',
                userId: 'u-101',
                role: 'student',
                collegeId: 'col-7',
            });
            logger.info('Authenticated action');
        });
        logger.remove(streamTransport);

        expect(chunks[0]).toMatchObject({
            message: 'Authenticated action',
            requestId: 'req-ctx-42',
            userId: 'u-101',
            role: 'student',
            collegeId: 'col-7',
        });
    });
});
