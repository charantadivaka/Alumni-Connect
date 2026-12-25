'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-jwt-secret-at-least-32-characters';

const { RedisRateLimitStore } = require('../../shared/middleware/rateLimiter');
const {
    getMatchedAlumni,
    normalizeSkill,
    buildMatchAggregationPipeline,
} = require('../../utils/matchingAlgorithm');

describe('Performance & Scalability Unit Suite', () => {
    it('RedisRateLimitStore tracks and resets local fallback counters cleanly', async () => {
        const store = new RedisRateLimitStore('test:');
        store.init({ windowMs: 60_000 });

        const first = await store.increment('1.2.3.4');
        expect(first.totalHits).toBe(1);
        expect(first.resetTime).toBeInstanceOf(Date);

        const second = await store.increment('1.2.3.4');
        expect(second.totalHits).toBe(2);

        await store.decrement('1.2.3.4');
        const third = await store.increment('1.2.3.4');
        expect(third.totalHits).toBe(2);

        await store.resetKey('1.2.3.4');
        const afterReset = await store.increment('1.2.3.4');
        expect(afterReset.totalHits).toBe(1);
    });

    it('getMatchedAlumni handles plain .lean() objects as well as Mongoose docs', () => {
        const student = {
            skills: ['React', 'Node.js'],
            careerInterests: ['FinTech'],
            department: 'CSE',
        };
        const alumniList = [
            { _id: 'a1', skills: ['React'], industry: 'FinTech', department: 'CSE', mentorshipAvailability: 'Available' },
            { _id: 'a2', toObject: () => ({ _id: 'a2', skills: [], industry: 'Other', department: 'ECE' }), skills: [] },
        ];

        const ranked = getMatchedAlumni(student, alumniList);
        expect(ranked[0]._id).toBe('a1');
        expect(ranked[0].matchScore).toBe(11); // 3 (skill) + 5 (industry) + 2 (avail) + 1 (dept)
        expect(ranked[1]._id).toBe('a2');
        expect(ranked[1].matchScore).toBe(0);
    });

    it('normalizeSkill resolves common tech aliases and buildMatchAggregationPipeline paginates via $facet', () => {
        expect(normalizeSkill('JS')).toBe('javascript');
        expect(normalizeSkill('Node.js')).toBe('nodejs');
        expect(normalizeSkill('k8s')).toBe('kubernetes');

        const student = {
            skills: ['JS', 'Node'],
            careerInterests: ['Cloud'],
            department: 'CSE',
        };
        const alumni = [
            { _id: 'a1', skills: ['JavaScript', 'NodeJS'], industry: 'Cloud', department: 'CSE', mentorshipAvailability: 'Available' },
        ];
        const ranked = getMatchedAlumni(student, alumni);
        expect(ranked[0].matchScore).toBe(14); // 6 (2 alias skills) + 5 (industry) + 2 (avail) + 1 (dept)

        const pipeline = buildMatchAggregationPipeline({
            filter: { role: 'alumni' },
            student,
            skip: 20,
            limit: 10,
        });
        const facetStage = pipeline.find((s) => s.$facet);
        expect(facetStage.$facet.data).toEqual(
            expect.arrayContaining([{ $skip: 20 }, { $limit: 10 }])
        );

        const defaultSort = pipeline.find((s) => s.$sort).$sort;
        expect(defaultSort).toEqual({ matchScore: -1, rating: -1, createdAt: -1 });
        const activeSort = buildMatchAggregationPipeline({
            filter: { role: 'alumni' },
            student,
            sort: 'mostActive',
        }).find((s) => s.$sort).$sort;
        expect(activeSort).toEqual({ studentsHelped: -1, matchScore: -1, createdAt: -1 });
        const mentoredSort = buildMatchAggregationPipeline({
            filter: { role: 'alumni' },
            student,
            sort: 'mostMentored',
        }).find((s) => s.$sort).$sort;
        expect(mentoredSort).toEqual({ mentorshipsCount: -1, matchScore: -1, createdAt: -1 });
    });

    it('server exports app & server cleanly without connecting DB on import and configures CORS/proxy', () => {
        const { app, server } = require('../../server');
        expect(app).toBeDefined();
        expect(server).toBeDefined();
        expect(app.get('trust proxy')).toBeGreaterThanOrEqual(0);

        // L-01: CORS middleware must run before global rate limiter so 429s carry CORS headers
        const stack = app._router?.stack || app.router?.stack || [];
        const corsIdx = stack.findIndex((l) => l.name === 'corsMiddleware');
        const limiterIdx = stack.findIndex(
            (l) => l.regexp && !l.regexp.fast_slash && l.regexp.toString().includes('api') && l.regexp.test('/api/')
        );
        expect(corsIdx).toBeGreaterThanOrEqual(0);
        expect(limiterIdx).toBeGreaterThan(corsIdx);
    });

    it('helmet CSP middleware emits strict Content-Security-Policy header matching config', async () => {
        const helmet = require('helmet');
        const { cspDirectives } = require('../../shared/config/csp');
        const mw = helmet({ contentSecurityPolicy: { directives: cspDirectives } });

        const headers = {};
        const req = { headers: {} };
        const res = {
            setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
            getHeader: (k) => headers[k.toLowerCase()],
            removeHeader: (k) => { delete headers[k.toLowerCase()]; },
        };

        await new Promise((resolve, reject) => mw(req, res, (err) => (err ? reject(err) : resolve())));

        const csp = headers['content-security-policy'];
        expect(csp).toBeDefined();
        expect(csp).toContain("default-src 'self'");
        expect(csp).toContain("object-src 'none'");
        expect(csp).toContain("frame-ancestors 'none'");
        expect(csp).toContain('https://checkout.razorpay.com');
        expect(csp).toContain('https://api.cloudinary.com');
    });

    it('H-07: buildAllowedOrigins normalizes origins, supports CLIENT_ORIGINS, and excludes localhost in prod', () => {
        const { buildAllowedOrigins } = require('../../shared/config');

        const prodOrigins = buildAllowedOrigins({
            clientUrl: 'https://alumni.vercel.app/',
            clientOriginsRaw: 'https://www.alumni.edu/, https://alumni.vercel.app',
            isProduction: true,
        });
        expect(prodOrigins).toEqual(['https://alumni.vercel.app', 'https://www.alumni.edu']);
        expect(prodOrigins).not.toContain('http://127.0.0.1:5173');
        expect(prodOrigins).not.toContain('http://localhost:5173');

        const devOrigins = buildAllowedOrigins({
            clientUrl: 'http://localhost:5173/',
            clientOriginsRaw: '',
            isProduction: false,
        });
        expect(devOrigins).toContain('http://localhost:5173');
        expect(devOrigins).toContain('http://127.0.0.1:5173');
    });
});
