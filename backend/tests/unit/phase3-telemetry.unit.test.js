'use strict';

const {
    initSentry,
    captureException,
    scrubSentryEvent,
    isSentryInitialized,
} = require('../../config/sentry');
const { buildTracesUrl, isTracingEnabled } = require('../../tracing');

describe('Phase 3 Sentry & OpenTelemetry Unit Suite (Tasks 15 & 17)', () => {
    it('keeps Sentry disabled without SENTRY_DSN and safely no-ops captureException', () => {
        expect(initSentry({ dsn: '' })).toBe(false);
        expect(isSentryInitialized()).toBe(false);
        expect(captureException(new Error('No-op test'))).toBeNull();
    });

    it('scrubSentryEvent redacts headers, cookies, query tokens, body, and extras', () => {
        const scrubbed = scrubSentryEvent({
            request: {
                url: '/api/auth/reset-password?token=secret-tok&mode=setup',
                headers: {
                    authorization: 'Bearer eyJhbGc...',
                    cookie: 'jwt=abc',
                    'user-agent': 'jest',
                },
                cookies: { jwt: 'abc' },
                data: {
                    email: 'alice@college.edu',
                    password: 'secret-password',
                    role: 'student',
                },
            },
            extra: {
                apiKey: 'ak_live_123',
                requestId: 'req-42',
            },
        });

        expect(scrubbed.request.url).toBe('/api/auth/reset-password?token=[REDACTED]&mode=setup');
        expect(scrubbed.request.headers.authorization).toBe('[REDACTED]');
        expect(scrubbed.request.headers.cookie).toBe('[REDACTED]');
        expect(scrubbed.request.headers['user-agent']).toBe('jest');
        expect(scrubbed.request.cookies).toBe('[REDACTED]');
        expect(scrubbed.request.data).toEqual({
            email: 'a***@college.edu',
            password: '[REDACTED]',
            role: 'student',
        });
        expect(scrubbed.extra).toEqual({
            apiKey: '[REDACTED]',
            requestId: 'req-42',
        });
    });

    it('keeps OpenTelemetry disabled without OTEL_EXPORTER_OTLP_ENDPOINT and normalizes traces URL', () => {
        expect(isTracingEnabled()).toBe(false);
        expect(buildTracesUrl('http://localhost:4318')).toBe('http://localhost:4318/v1/traces');
        expect(buildTracesUrl('http://localhost:4318/')).toBe('http://localhost:4318/v1/traces');
        expect(buildTracesUrl('http://otel-collector:4318/v1/traces')).toBe(
            'http://otel-collector:4318/v1/traces'
        );
    });
});
