'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret-minimum-32-characters';
process.env.METRICS_TOKEN = 'test-metrics-scrape-token';

jest.mock('../../middleware/authMiddleware', () => ({
    protect: jest.fn((req, res, next) => {
        if (!req.headers?.authorization || req.headers['x-test-invalid']) {
            return res.status(401).json({ message: 'Not authorized' });
        }
        req.user = { _id: 'admin1', role: req.headers['x-test-role'] || 'admin' };
        return next();
    }),
    roleCheck: jest.fn((roles) => (req, res, next) => {
        if (!req.user || !roles.includes(req.user.role)) {
            return res.status(403).json({ message: 'Forbidden' });
        }
        return next();
    }),
}));

const {
    register,
    metricsMiddleware,
    metricsAuthGuard,
    metricsHandler,
    normalizeRouteLabel,
    recordCacheOutcome,
    recordBullmqJob,
} = require('../../config/metrics');

const makeRes = () => {
    const EventEmitter = require('events');
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = {};
    res.status = jest.fn((code) => {
        res.statusCode = code;
        return res;
    });
    res.json = jest.fn((body) => {
        res.body = body;
        return res;
    });
    res.set = jest.fn((k, v) => {
        res.headers[k.toLowerCase()] = v;
    });
    res.end = jest.fn((text) => {
        res.body = text;
    });
    return res;
};

describe('Prometheus Metrics & Guard Unit Suite', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('normalizes ObjectId path segments to prevent high-cardinality labels', () => {
        expect(normalizeRouteLabel({
            route: { path: '/:id' },
            baseUrl: '/api/jobs',
        })).toBe('/api/jobs/:id');

        expect(normalizeRouteLabel({
            path: '/api/profile/507f1f77bcf86cd799439011',
        })).toBe('/api/profile/:id');
    });

    it('metricsMiddleware records HTTP counters & latency and metricsHandler renders Prometheus text', async () => {
        const req = { method: 'GET', path: '/api/health' };
        const res = makeRes();
        const next = jest.fn();

        metricsMiddleware(req, res, next);
        expect(next).toHaveBeenCalledTimes(1);

        res.statusCode = 200;
        res.emit('finish');

        recordCacheOutcome('hit');
        recordBullmqJob('EmailQueue', 'OTP', 'completed', 0.12);

        const scrapeRes = makeRes();
        await metricsHandler({}, scrapeRes, jest.fn());

        expect(scrapeRes.headers['content-type']).toBe(register.contentType);
        expect(scrapeRes.body).toContain('http_requests_total');
        expect(scrapeRes.body).toContain('http_request_duration_seconds');
        expect(scrapeRes.body).toContain('cache_requests_total{outcome="hit"}');
        expect(scrapeRes.body).toContain('bullmq_jobs_total{queue="EmailQueue",job_name="OTP",status="completed"}');
    });

    it('metricsAuthGuard accepts valid METRICS_TOKEN, rejects invalid token, and requires admin otherwise', () => {
        const next = jest.fn();

        // Valid static scraper token
        const resOk = makeRes();
        metricsAuthGuard({ headers: { authorization: 'Bearer test-metrics-scrape-token' } }, resOk, next);
        expect(next).toHaveBeenCalledTimes(1);

        // Wrong token with no valid JWT -> falls back to protect (401)
        const resBad = makeRes();
        metricsAuthGuard({ headers: { authorization: 'Bearer wrong-token', 'x-test-invalid': 'true' } }, resBad, next);
        expect(resBad.status).toHaveBeenCalledWith(401);

        // No token -> falls back to protect + roleCheck(['admin'])
        const resNoAuth = makeRes();
        metricsAuthGuard({ headers: {} }, resNoAuth, next);
        expect(resNoAuth.status).toHaveBeenCalledWith(401);

        // Non-admin JWT -> 403
        const resStudent = makeRes();
        metricsAuthGuard({ headers: { authorization: 'Bearer user-jwt', 'x-test-role': 'student' } }, resStudent, next);
        expect(resStudent.status).toHaveBeenCalledWith(403);
    });
});
