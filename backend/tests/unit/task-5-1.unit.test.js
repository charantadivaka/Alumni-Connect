'use strict';

describe('Task 5.1 Infra, BullMQ, ES & Metrics Unit Suite (HIGH-10, MED-04, MED-05)', () => {
    afterEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        jest.restoreAllMocks();
    });

    it('initElasticsearch skips immediately in production when ELASTICSEARCH_NODE is unset (MED-04)', async () => {
        jest.doMock('../../shared/config', () => ({
            elasticsearch: { node: '', apiKey: '' },
            server: { isProduction: true, nodeEnv: 'production' },
        }));
        const clientCtor = jest.fn();
        jest.doMock('@elastic/elasticsearch', () => ({ Client: clientCtor }));

        const es = require('../../config/elasticsearch');
        await es.initElasticsearch();

        expect(clientCtor).not.toHaveBeenCalled();
        expect(es.getEsClient()).toBeNull();
        expect(es.JOBS_MAPPING.properties.location).toEqual({
            type: 'text',
            fields: { keyword: { type: 'keyword' } },
        });
        expect(es.USERS_MAPPING.properties.skills).toEqual({
            type: 'text',
            fields: { keyword: { type: 'keyword' } },
        });
    });

    it('metrics.normalizeRouteLabel collapses 404 paths to unmatched while normalizing ObjectIds (MED-05)', () => {
        const { normalizeRouteLabel } = require('../../config/metrics');

        expect(normalizeRouteLabel({ path: '/random/scanner/404-path' }, { statusCode: 404 })).toBe('unmatched');
        expect(normalizeRouteLabel({ path: '/api/profile/507f1f77bcf86cd799439011' })).toBe('/api/profile/:id');
    });

    it('RedisRateLimitStore uses atomic Lua eval when Redis supports it and prunes bounded fallback Map (MED-05)', async () => {
        const mockEval = jest.fn().mockResolvedValue([3, 45000]);
        jest.doMock('../../config/redis', () => ({
            getRedisClient: () => ({ isDummy: false, eval: mockEval }),
        }));

        const { RedisRateLimitStore } = require('../../shared/middleware/rateLimiter');
        const store = new RedisRateLimitStore('rl:test:');
        store.init({ windowMs: 60000 });

        const res = await store.increment('10.0.0.1');
        expect(mockEval).toHaveBeenCalledTimes(1);
        expect(res.totalHits).toBe(3);

        // Fallback Map pruning cap test
        mockEval.mockRejectedValue(new Error('redis down'));
        for (let i = 0; i < 10005; i++) {
            await store.increment(`ip-${i}`);
        }
        expect(store.localHits.size).toBeLessThanOrEqual(10000);
    });

    it('emailService escapes HTML variables, attaches requestId & OTP cleanup, and throws on worker SMTP failure (MED-05)', async () => {
        const addMock = jest.fn().mockResolvedValue({ id: 'e1' });
        const sendMailMock = jest.fn().mockResolvedValue({ messageId: 'm1' });

        jest.doMock('../../shared/jobs/email.queue', () => ({ emailQueue: { add: addMock } }));
        jest.doMock('../../shared/config', () => ({
            email: { isConfigured: true, host: 'smtp.test', port: 587, secure: false, user: 'u', pass: 'p', from: 'noreply@test' },
            server: { isProduction: false },
            logging: { dir: 'logs' },
        }));
        jest.doMock('nodemailer', () => ({
            createTransport: () => ({ sendMail: sendMailMock }),
        }));
        jest.doMock('../../config/logger', () => ({
            getLogContext: () => ({ requestId: 'req-abc-123' }),
            info: jest.fn(),
            error: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
        }));

        const emailService = require('../../utils/emailService');
        await emailService.sendOtpEmail('user@example.com', '123456', '<img src=x onerror=alert(1)>');

        expect(addMock).toHaveBeenCalledWith(
            'sendOtpEmail',
            expect.objectContaining({
                type: 'OTP',
                requestId: 'req-abc-123',
            }),
            { removeOnComplete: true, removeOnFail: true }
        );

        await emailService._sendOtpEmail('user@example.com', '123456', '<script>alert(1)</script>');
        expect(sendMailMock.mock.calls[0][0].html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(sendMailMock.mock.calls[0][0].html).not.toContain('<script>');

        sendMailMock.mockRejectedValueOnce(new Error('SMTP 421 busy'));
        await expect(
            emailService._sendMentorshipAcceptedEmail('s@test.com', 'Student', 'Mentor', 'Career')
        ).rejects.toThrow('SMTP 421 busy');
    });

    it('H-06: emailService.createTransporter fails closed in production when SMTP is not configured', async () => {
        const createTestAccountMock = jest.fn();

        jest.doMock('../../shared/jobs/email.queue', () => ({ emailQueue: null }));
        jest.doMock('../../shared/config', () => ({
            email: { isConfigured: false, host: 'smtp.gmail.com', port: 587, secure: false, user: null, pass: null, from: 'noreply@test' },
            server: { isProduction: true },
        }));
        jest.doMock('nodemailer', () => ({
            createTransport: jest.fn(),
            createTestAccount: createTestAccountMock,
        }));
        jest.doMock('../../config/logger', () => ({
            getLogContext: () => ({}),
            info: jest.fn(),
            error: jest.fn(),
            warn: jest.fn(),
            debug: jest.fn(),
        }));

        const emailService = require('../../utils/emailService');
        await expect(emailService.createTransporter()).rejects.toThrow(/SMTP email service is not configured in production/i);
        expect(createTestAccountMock).not.toHaveBeenCalled();
    });
});
