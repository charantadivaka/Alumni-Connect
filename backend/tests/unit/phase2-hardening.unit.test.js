'use strict';

const { Writable } = require('stream');
const winston = require('winston');
const logger = require('../../config/logger');
const { validateEnv } = require('../../shared/config');
const { csrfProtection, CSRF_COOKIE_NAME } = require('../../shared/middleware/csrfProtection');
const { createRateLimitHandler } = require('../../shared/middleware/rateLimiter');
const {
    GENESIS_HASH,
    computeAuditHash,
    verifyAuditLogChain,
    recordAuditLog,
} = require('../../shared/services/auditLog.service');

const captureLogger = () => {
    const entries = [];
    const transport = new winston.transports.Stream({
        stream: new Writable({
            write(chunk, _enc, cb) {
                entries.push(JSON.parse(chunk.toString()));
                cb();
            },
        }),
    });
    logger.add(transport);
    return {
        entries,
        restore: () => logger.remove(transport),
    };
};

describe('Phase 2 Hardening Unit Suite (Tasks 8, 9, 10)', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('Task 8: Zod Environment Validation', () => {
        const validBaseEnv = {
            NODE_ENV: 'production',
            PORT: '5000',
            MONGO_URI: 'mongodb://localhost:27017/alumni-test',
            CLIENT_URL: 'https://alumni.example.com',
            REDIS_URL: 'redis://localhost:6379',
            ELASTICSEARCH_NODE: 'http://localhost:9200',
            JWT_SECRET: 'a-very-strong-random-secret-key-over-32-chars',
            ADMIN_PASSWORD_HASH: '$2b$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234',
        };

        it('accepts a valid production environment and coerces numeric defaults', () => {
            const res = validateEnv(validBaseEnv);
            expect(res.success).toBe(true);
            expect(res.errors).toEqual([]);
            expect(res.data.PORT).toBe(5000);
            expect(res.data.REDIS_PORT).toBe(6379);
            expect(res.data.RATE_LIMIT_MAX).toBe(300);
        });

        it('flags invalid URLs, out-of-range ports, placeholder JWT_SECRET, and missing admin hash', () => {
            const res = validateEnv({
                NODE_ENV: 'production',
                PORT: '99999',
                CLIENT_URL: 'not-a-url',
                REDIS_URL: 'http://not-redis:6379',
                JWT_SECRET: 'change_this_to_a_long_random_string_min_32_chars',
            });
            expect(res.success).toBe(false);
            expect(res.errors.some((e) => e.startsWith('PORT:'))).toBe(true);
            expect(res.errors.some((e) => e.startsWith('CLIENT_URL:'))).toBe(true);
            expect(res.errors.some((e) => e.startsWith('REDIS_URL:'))).toBe(true);
            expect(res.errors.some((e) => e.startsWith('JWT_SECRET:'))).toBe(true);
            expect(res.errors.some((e) => e.startsWith('ADMIN_PASSWORD_HASH:'))).toBe(true);
        });

        it('enforces paired secret completeness and warns when Razorpay webhook secret is missing', () => {
            const partial = validateEnv({
                ...validBaseEnv,
                RAZORPAY_KEY_ID: 'rzp_test_123',
                SMTP_USER: 'mailer@example.com',
                CLOUDINARY_CLOUD_NAME: 'demo-cloud',
            });
            expect(partial.success).toBe(false);
            expect(partial.errors.some((e) => e.includes('Razorpay config is incomplete'))).toBe(true);
            expect(partial.errors.some((e) => e.includes('SMTP config is incomplete'))).toBe(true);
            expect(partial.errors.some((e) => e.includes('Cloudinary config is incomplete'))).toBe(true);

            const noWebhook = validateEnv({
                ...validBaseEnv,
                RAZORPAY_KEY_ID: 'rzp_test_123',
                RAZORPAY_KEY_SECRET: 'secret_123',
            });
            expect(noWebhook.success).toBe(true);
            expect(noWebhook.warnings.some((w) => w.includes('RAZORPAY_WEBHOOK_SECRET'))).toBe(true);
        });
    });

    describe('Task 9: Structured Security Event Logging', () => {
        it('logger.security emits structured security.event entries with redaction', () => {
            const cap = captureLogger();
            logger.security('LOGIN_FAILED', {
                email: 'student@college.edu',
                password: 'do-not-leak-password',
                reason: 'invalid_password',
            });
            cap.restore();

            expect(cap.entries[0]).toMatchObject({
                level: 'warn',
                message: 'security.event',
                event: 'LOGIN_FAILED',
                email: 's***@college.edu',
                password: '[REDACTED]',
                reason: 'invalid_password',
            });
        });

        it('csrfProtection logs CSRF_ORIGIN_FORBIDDEN and CSRF_TOKEN_INVALID events', () => {
            const spy = jest.spyOn(logger, 'security').mockImplementation(() => {});
            const guard = csrfProtection(['https://allowed.example.com']);
            const makeRes = () => ({
                status: jest.fn().mockReturnThis(),
                json: jest.fn().mockReturnThis(),
            });

            const resOrigin = makeRes();
            guard(
                {
                    method: 'POST',
                    path: '/api/jobs',
                    originalUrl: '/api/jobs',
                    ip: '1.2.3.4',
                    cookies: { jwt: 'tok', [CSRF_COOKIE_NAME]: 'a'.repeat(32) },
                    headers: { origin: 'https://evil.example.com', 'x-csrf-token': 'a'.repeat(32) },
                },
                resOrigin,
                jest.fn()
            );
            expect(resOrigin.status).toHaveBeenCalledWith(403);
            expect(spy).toHaveBeenCalledWith(
                'CSRF_ORIGIN_FORBIDDEN',
                expect.objectContaining({ origin: 'https://evil.example.com' })
            );

            const resMismatch = makeRes();
            guard(
                {
                    method: 'POST',
                    path: '/api/jobs',
                    originalUrl: '/api/jobs',
                    ip: '1.2.3.4',
                    cookies: { jwt: 'tok', [CSRF_COOKIE_NAME]: 'a'.repeat(32) },
                    headers: { origin: 'https://allowed.example.com', 'x-csrf-token': 'b'.repeat(32) },
                },
                resMismatch,
                jest.fn()
            );
            expect(resMismatch.status).toHaveBeenCalledWith(403);
            expect(spy).toHaveBeenCalledWith(
                'CSRF_TOKEN_INVALID',
                expect.objectContaining({ reason: 'mismatch' })
            );
        });

        it('createRateLimitHandler logs RATE_LIMIT_EXCEEDED and returns 429', () => {
            const spy = jest.spyOn(logger, 'security').mockImplementation(() => {});
            const handler = createRateLimitHandler('auth', { message: 'Slow down' });
            const res = {
                status: jest.fn().mockReturnThis(),
                json: jest.fn().mockReturnThis(),
            };

            handler(
                { method: 'POST', originalUrl: '/api/auth/login', ip: '10.0.0.5' },
                res,
                jest.fn(),
                { statusCode: 429 }
            );

            expect(res.status).toHaveBeenCalledWith(429);
            expect(res.json).toHaveBeenCalledWith({ message: 'Slow down' });
            expect(spy).toHaveBeenCalledWith(
                'RATE_LIMIT_EXCEEDED',
                expect.objectContaining({ limiter: 'auth', ip: '10.0.0.5' })
            );
        });

        it('rotateRefreshToken logs REFRESH_TOKEN_REUSE when a revoked token is replayed', async () => {
            const spy = jest.spyOn(logger, 'security').mockImplementation(() => {});
            const RefreshToken = require('../../models/RefreshToken');
            const authService = require('../../modules/auth/auth.service');

            jest.spyOn(RefreshToken, 'findOneAndUpdate').mockResolvedValue(null);
            jest.spyOn(RefreshToken, 'findOne').mockResolvedValue({
                userId: '507f1f77bcf86cd799439011',
                familyId: 'fam-99',
                isRevoked: true,
            });
            jest.spyOn(RefreshToken, 'updateMany').mockResolvedValue({ modifiedCount: 2 });

            await expect(authService.rotateRefreshToken('replayed-raw-token')).rejects.toThrow(
                /reuse detected/i
            );
            expect(spy).toHaveBeenCalledWith(
                'REFRESH_TOKEN_REUSE',
                expect.objectContaining({ userId: '507f1f77bcf86cd799439011', familyId: 'fam-99' })
            );
        });
    });

    describe('Task 10: AuditLog Hash Chaining & Failure Metric', () => {
        it('chains sequential AuditLog entries and detects tampering via verifyAuditLogChain', async () => {
            const AuditLog = require('../../models/AuditLog');
            const saved = [];

            jest.spyOn(AuditLog, 'findOne').mockImplementation(() => ({
                sort: () => ({
                    select: () => ({
                        lean: async () => (saved.length ? saved[saved.length - 1] : null),
                    }),
                }),
            }));
            jest.spyOn(AuditLog, 'create').mockImplementation(async (doc) => {
                saved.push({ ...doc });
                return saved[saved.length - 1];
            });

            const actor = { _id: '507f1f77bcf86cd799439011', role: 'admin', name: 'Admin', email: 'admin@test.edu' };
            await recordAuditLog({ actor, action: 'VERIFY_USER', details: 'Verified Alice' });
            await recordAuditLog({ actor, action: 'SUSPEND_USER', details: 'Suspended Bob' });

            expect(saved[0].prevHash).toBe(GENESIS_HASH);
            expect(saved[0].entryHash).toBe(computeAuditHash(saved[0], GENESIS_HASH));
            expect(saved[1].prevHash).toBe(saved[0].entryHash);
            expect(verifyAuditLogChain(saved)).toEqual({ valid: true, brokenIndex: null, checked: 2 });

            const tampered = saved.map((e) => ({ ...e }));
            tampered[0].details = 'Tampered details';
            expect(verifyAuditLogChain(tampered)).toEqual({ valid: false, brokenIndex: 0, checked: 1 });
        });

        it('increments audit_log_failures_total and logs via Winston when AuditLog.create fails', async () => {
            const AuditLog = require('../../models/AuditLog');
            const metrics = require('../../config/metrics');
            const errSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
            const metricSpy = jest.spyOn(metrics, 'recordAuditLogFailure');

            jest.spyOn(AuditLog, 'findOne').mockImplementation(() => ({
                sort: () => ({ select: () => ({ lean: async () => null }) }),
            }));
            jest.spyOn(AuditLog, 'create').mockRejectedValue(new Error('Mongo write failed'));

            const res = await recordAuditLog({
                actor: { _id: '507f1f77bcf86cd799439011', role: 'admin', name: 'Admin' },
                action: 'DELETE_JOB',
            });

            expect(res).toBeNull();
            expect(metricSpy).toHaveBeenCalledTimes(1);
            expect(errSpy).toHaveBeenCalledWith(
                '[AuditLogService] Failed to record audit log',
                expect.objectContaining({ action: 'DELETE_JOB', error: 'Mongo write failed' })
            );

            const rendered = await metrics.register.metrics();
            expect(rendered).toContain('audit_log_failures_total');
        });
    });
});
