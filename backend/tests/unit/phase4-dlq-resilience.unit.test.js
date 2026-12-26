'use strict';

const logger = require('../../config/logger');
const { register } = require('../../config/metrics');
const {
    isJobExhausted,
    moveToDeadLetter,
} = require('../../shared/jobs/dlq.queue');
const {
    CircuitBreaker,
    withTimeout,
} = require('../../shared/utils/circuitBreaker');

describe('Phase 4 DLQ & Circuit Breaker Unit Suite (Tasks 18 & 19)', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('isJobExhausted accurately checks retry exhaustion', () => {
        expect(isJobExhausted(null)).toBe(false);
        expect(isJobExhausted({ attemptsMade: 1, opts: { attempts: 4 } })).toBe(false);
        expect(isJobExhausted({ attemptsMade: 4, opts: { attempts: 4 } })).toBe(true);
        expect(isJobExhausted({ attemptsMade: 1, opts: {} })).toBe(true);
    });

    it('moveToDeadLetter scrubs sensitive fields before enqueueing to DeadLetterQueue', async () => {
        const errSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
        const fakeDlq = { add: jest.fn().mockResolvedValue({ id: 'dlq-1' }) };
        const job = {
            id: '42',
            name: 'sendOtpEmail',
            attemptsMade: 4,
            opts: { attempts: 4 },
            data: {
                type: 'OTP',
                requestId: 'req-dlq-1',
                payload: {
                    toEmail: 'student@college.edu',
                    otp: '999111',
                    resetToken: 'tok-secret',
                },
            },
        };

        const enqueued = await moveToDeadLetter('EmailQueue', job, new Error('SMTP 550'), fakeDlq);
        expect(enqueued).toBe(true);
        expect(errSpy).toHaveBeenCalledWith(
            '[DLQ] Job exhausted retries',
            expect.objectContaining({ sourceQueue: 'EmailQueue', jobId: '42', error: 'SMTP 550' })
        );
        expect(fakeDlq.add).toHaveBeenCalledWith(
            'EmailQueue:sendOtpEmail',
            expect.objectContaining({
                sourceQueue: 'EmailQueue',
                originalJobId: '42',
                requestId: 'req-dlq-1',
                data: expect.objectContaining({
                    payload: expect.objectContaining({
                        toEmail: 's***@college.edu',
                        otp: '[REDACTED]',
                        resetToken: '[REDACTED]',
                    }),
                }),
            })
        );
    });

    it('withTimeout resolves fast calls and rejects timed-out calls with OUTBOUND_TIMEOUT', async () => {
        await expect(withTimeout(() => Promise.resolve('ok'), 200, 'fast')).resolves.toBe('ok');
        await expect(
            withTimeout(() => new Promise((r) => setTimeout(r, 150)), 20, 'slow-api')
        ).rejects.toMatchObject({
            code: 'OUTBOUND_TIMEOUT',
            statusCode: 504,
        });
    });

    it('CircuitBreaker transitions closed -> open -> half_open -> closed and exposes Prometheus metric', async () => {
        jest.spyOn(logger, 'warn').mockImplementation(() => {});
        jest.spyOn(logger, 'info').mockImplementation(() => {});
        let fakeNow = 1000;
        const breaker = new CircuitBreaker({
            name: 'test_dep',
            failureThreshold: 2,
            resetTimeoutMs: 5000,
            timeoutMs: 200,
            now: () => fakeNow,
        });

        await expect(breaker.execute(() => Promise.reject(new Error('boom 1')))).rejects.toThrow('boom 1');
        expect(breaker.state).toBe('closed');

        await expect(breaker.execute(() => Promise.reject(new Error('boom 2')))).rejects.toThrow('boom 2');
        expect(breaker.state).toBe('open');

        // Fail fast while open
        await expect(breaker.execute(() => Promise.resolve('nope'))).rejects.toMatchObject({
            code: 'CIRCUIT_OPEN',
            statusCode: 503,
        });

        const openMetrics = await register.metrics();
        expect(openMetrics).toContain('circuit_breaker_state{dependency="test_dep"} 2');

        // After resetTimeoutMs, probe succeeds and breaker closes
        fakeNow += 5001;
        await expect(breaker.execute(() => Promise.resolve('recovered'))).resolves.toBe('recovered');
        expect(breaker.state).toBe('closed');

        const closedMetrics = await register.metrics();
        expect(closedMetrics).toContain('circuit_breaker_state{dependency="test_dep"} 0');
    });
});
