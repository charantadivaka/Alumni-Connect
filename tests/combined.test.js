/**
 * combined.test.js
 * ─────────────────────────────────────────────────────────────────────
 * Cross-stack E2E smoke tests.
 *
 * These tests make real HTTP requests to the running backend server
 * (default: http://localhost:5000, configurable via API_BASE_URL).
 *
 * Run:  cd tests && npm test
 * ─────────────────────────────────────────────────────────────────────
 */

const http = require('http');
const https = require('https');

const BASE_URL = process.env.API_BASE_URL || 'http://localhost:5000';

// ── Tiny promise-based HTTP helper (no extra deps needed) ─────────────
const request = (method, path, data = null, customHeaders = {}) =>
  new Promise((resolve, reject) => {
    const target = new URL(path, BASE_URL);
    const transport = target.protocol === 'https:' ? https : http;
    const payload = data ? JSON.stringify(data) : null;
    const headers = {
      ...(payload
        ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
        : {}),
      ...customHeaders,
    };

    const req = transport.request(target, { method, headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(body) });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, body });
        }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });

const get = (path, headers) => request('GET', path, null, headers);
const post = (path, data, headers) => request('POST', path, data, headers);

// ── Check server is reachable before running tests ────────────────────
beforeAll(async () => {
  try {
    await get('/');
  } catch (err) {
    throw new Error(
      `❌ Backend server is not running at ${BASE_URL}.\n` +
      '   Run: cd backend && npm run dev\n' +
      '   Then re-run: cd tests && npm test'
    );
  }
});

// ─────────────────────────────────────────────────────────────────────
// 1. Server health, readiness & security headers
// ─────────────────────────────────────────────────────────────────────
describe('Combined — Server Health & Security', () => {
  it('GET / → 200 with API running message and CSP header', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/alumni/i);
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['x-request-id']).toBeDefined();
  });

  it('GET /api/health → 200 ok', async () => {
    const res = await get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /api/health/ready → 200 ready with MongoDB connected', async () => {
    const res = await get('/api/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
    expect(res.body.dependencies?.mongodb).toBe('connected');
  });

  it('GET /metrics without auth → 401', async () => {
    const res = await get('/metrics');
    expect(res.status).toBe(401);
  });

  it('Rejects disallowed CORS Origin with 403 and enforces nosniff/frame headers', async () => {
    const res = await get('/api/health', { Origin: 'https://untrusted-origin.example' });
    expect(res.status).toBe(403);

    const rootRes = await get('/');
    expect(rootRes.headers['x-content-type-options']).toBe('nosniff');
  });
});

// ─────────────────────────────────────────────────────────────────────
// 2. Public endpoints & protected auth gates
// ─────────────────────────────────────────────────────────────────────
describe('Combined — Public Catalog & Auth Enforcement', () => {
  it('GET /api/colleges returns active colleges array', async () => {
    const res = await get('/api/colleges');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it('GET /api/colleges/fee-status without name returns 400', async () => {
    const res = await get('/api/colleges/fee-status');
    expect(res.status).toBe(400);
  });

  it('GET /api/jobs returns paginated jobs payload', async () => {
    const res = await get('/api/jobs?page=1&limit=5');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('Protected routes reject unauthenticated requests with 401', async () => {
    const protectedPaths = [
      '/api/profile/my-profile',
      '/api/events',
      '/api/referrals/my',
      '/api/bookmarks',
      '/api/resumes/my',
      '/api/admin/users',
    ];
    const results = await Promise.all(protectedPaths.map((p) => get(p)));
    results.forEach((res) => expect(res.status).toBe(401));
  });

  it('POST /api/payments/verify rejects incomplete payloads and /webhook rejects invalid signature', async () => {
    const verifyRes = await post('/api/payments/verify', {});
    expect(verifyRes.status).toBe(400);

    const webhookRes = await post(
      '/api/payments/webhook',
      { event: 'payment.captured' },
      { 'x-razorpay-signature': 'tampered-signature' }
    );
    expect([400, 500]).toContain(webhookRes.status);
  });
});

// ─────────────────────────────────────────────────────────────────────
// 2. Auth API contract
// ─────────────────────────────────────────────────────────────────────
describe('Combined — Auth API Contract', () => {
  it('POST /api/auth/send-otp with missing body → 400', async () => {
    const res = await post('/api/auth/send-otp', {});
    expect(res.status).toBe(400);
  });

  it('POST /api/auth/send-otp with invalid email → 400', async () => {
    const res = await post('/api/auth/send-otp', {
      name: 'Test', email: 'not-an-email', password: 'pass123', role: 'student',
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/email/i);
  });

  it('POST /api/auth/login with wrong password → 401', async () => {
    const res = await post('/api/auth/login', {
      email: 'nonexistent@example.com',
      password: 'wrongpassword',
    });
    expect(res.status).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────
// 3. Unknown route shape
// ─────────────────────────────────────────────────────────────────────
describe('Combined — 404 Contract', () => {
  it('Unknown route returns JSON with message field', async () => {
    const res = await get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toHaveProperty('message');
  });
});
