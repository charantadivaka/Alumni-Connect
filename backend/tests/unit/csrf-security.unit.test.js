'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret-minimum-32-characters';

const User = require('../../models/User');
const authRoutes = require('../../modules/auth/auth.routes');
const { app } = require('../../server');
const {
    csrfProtection,
    setCsrfCookie,
    clearCsrfCookie,
    CSRF_COOKIE_NAME,
} = require('../../shared/middleware/csrfProtection');

const createMockRes = () => {
    const res = {
        statusCode: 200,
        headers: {},
        cookies: {},
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
        setHeader(name, value) {
            this.headers[name.toLowerCase()] = value;
        },
        cookie(name, value) {
            this.cookies[name] = value;
        },
    };
    return res;
};

describe('Task 1.1 Security Hardening Unit Suite (CRIT-01, CRIT-02, CRIT-03, MED-01)', () => {
    it('User schema toJSON and toObject strip password hash (CRIT-03)', () => {
        const doc = new User({
            name: 'Alice',
            email: 'alice@college.edu',
            password: '$2b$12$fakehashedpasswordvalue1234567890123456',
            role: 'student',
            collegeRollNumber: '21CS001',
        });

        expect(doc.password).toBeTruthy();
        expect(doc.toJSON().password).toBeUndefined();
        expect(doc.toObject().password).toBeUndefined();
        expect(JSON.parse(JSON.stringify(doc)).password).toBeUndefined();
    });

    it('server.js registers jsonParser before mongoSanitize and csrfProtection (CRIT-01, CRIT-02)', () => {
        const stack = app._router.stack;
        const jsonIdx = stack.findIndex((l) => l.name === 'jsonParser');
        const cookieIdx = stack.findIndex((l) => l.name === 'cookieParser');
        const sanitizeIdx = stack.findIndex((l) => l.handle && l.handle.toString().includes('_sanitize('));
        const csrfIdx = stack.findIndex((l) => l.handle && l.handle.toString().includes('CSRF_TOKEN_INVALID'));
        const authMountIdx = stack.findIndex((l) => l.regexp && l.regexp.toString().includes('api\\/auth'));

        expect(jsonIdx).toBeGreaterThan(-1);
        expect(cookieIdx).toBeGreaterThan(jsonIdx);
        expect(sanitizeIdx).toBeGreaterThan(jsonIdx);
        expect(csrfIdx).toBeGreaterThan(cookieIdx);
        expect(authMountIdx).toBeGreaterThan(sanitizeIdx);
        expect(authMountIdx).toBeGreaterThan(csrfIdx);

        // Verify mongoSanitize strips $gt / dotted keys when req.body is already parsed
        const req = { body: { email: { $gt: '' }, 'nested.dot': 'bad', normal: 'ok' }, query: {}, params: {} };
        const next = jest.fn();
        stack[sanitizeIdx].handle(req, createMockRes(), next);
        expect(next).toHaveBeenCalledTimes(1);
        expect(req.body.email.$gt).toBeUndefined();
        expect(req.body.email._gt).toBe('');
        expect(req.body.nested_dot).toBe('bad');
    });

    describe('csrfProtection double-submit cookie & Origin checks (CRIT-02)', () => {
        const guard = csrfProtection(['https://app.example.com']);

        it('issues and clears CSRF cookie & mirrors X-CSRF-Token header', () => {
            const res = createMockRes();
            const tok = setCsrfCookie(res);
            expect(tok).toHaveLength(64);
            expect(res.cookies[CSRF_COOKIE_NAME]).toBe(tok);
            expect(res.headers['x-csrf-token']).toBe(tok);

            clearCsrfCookie(res);
            expect(res.cookies[CSRF_COOKIE_NAME]).toBe('');
        });

        it('allows safe methods, webhooks, and requests without auth cookies', () => {
            const next1 = jest.fn();
            guard({ method: 'GET', path: '/api/jobs', cookies: { jwt: 'abc' }, headers: {} }, createMockRes(), next1);
            expect(next1).toHaveBeenCalledTimes(1);

            const next2 = jest.fn();
            guard({ method: 'POST', path: '/api/jobs', cookies: {}, headers: {} }, createMockRes(), next2);
            expect(next2).toHaveBeenCalledTimes(1);

            const next3 = jest.fn();
            guard({ method: 'POST', path: '/api/payments/webhook', cookies: { jwt: 'abc' }, headers: {} }, createMockRes(), next3);
            expect(next3).toHaveBeenCalledTimes(1);
        });

        it('rejects cookie-authenticated POST without CSRF token or with untrusted Origin', () => {
            const tok = 'a'.repeat(64);

            const resMissing = createMockRes();
            const nextMissing = jest.fn();
            guard(
                { method: 'POST', path: '/api/jobs', cookies: { jwt: 'abc', [CSRF_COOKIE_NAME]: tok }, headers: {} },
                resMissing,
                nextMissing
            );
            expect(nextMissing).not.toHaveBeenCalled();
            expect(resMissing.statusCode).toBe(403);
            expect(resMissing.body.code).toBe('CSRF_TOKEN_INVALID');

            const resMismatch = createMockRes();
            guard(
                {
                    method: 'POST',
                    path: '/api/auth/refresh',
                    cookies: { refreshToken: 'abc', [CSRF_COOKIE_NAME]: tok },
                    headers: { 'x-csrf-token': 'b'.repeat(64) },
                },
                resMismatch,
                jest.fn()
            );
            expect(resMismatch.statusCode).toBe(403);
            expect(resMismatch.body.code).toBe('CSRF_TOKEN_INVALID');

            const resOrigin = createMockRes();
            guard(
                {
                    method: 'POST',
                    path: '/api/jobs',
                    cookies: { jwt: 'abc', [CSRF_COOKIE_NAME]: tok },
                    headers: { origin: 'https://evil.example', 'x-csrf-token': tok },
                },
                resOrigin,
                jest.fn()
            );
            expect(resOrigin.statusCode).toBe(403);
            expect(resOrigin.body.code).toBe('CSRF_ORIGIN_FORBIDDEN');
        });

        it('allows cookie-authenticated POST with trusted Origin and matching double-submit token', () => {
            const tok = 'a'.repeat(64);
            const res = createMockRes();
            const next = jest.fn();
            guard(
                {
                    method: 'POST',
                    path: '/api/jobs',
                    cookies: { jwt: 'abc', [CSRF_COOKIE_NAME]: tok },
                    headers: { origin: 'https://app.example.com', 'x-csrf-token': tok },
                },
                res,
                next
            );
            expect(next).toHaveBeenCalledTimes(1);
        });
    });

    it('auth.routes applies authLimiter strictly to credential/OTP/reset endpoints (MED-01)', () => {
        const layers = authRoutes.stack.filter((l) => l.route);
        const byPath = Object.fromEntries(
            layers.map((l) => [l.route.path, l.route.stack.length])
        );

        expect(byPath['/login']).toBeGreaterThanOrEqual(3);
        expect(byPath['/send-otp']).toBeGreaterThanOrEqual(3);
        expect(byPath['/verify-otp']).toBeGreaterThanOrEqual(3);
        expect(byPath['/admin/login']).toBeGreaterThanOrEqual(3);

        expect(byPath['/refresh']).toBe(1);
        expect(byPath['/logout']).toBe(1);
        expect(byPath['/csrf-token']).toBe(1);
        expect(byPath['/me']).toBe(2);
    });
});
