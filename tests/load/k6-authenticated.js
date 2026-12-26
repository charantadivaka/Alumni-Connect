import http from 'k6/http';
import { check, group, sleep } from 'k6';

/**
 * AlumniConnect Authenticated k6 Load Test
 * ────────────────────────────────────────
 * Exercises an authenticated user journey (profile check, jobs board,
 * alumni directory, notifications, readiness) with p95/p99 thresholds.
 *
 * Credentials MUST be supplied via environment variables (never hardcoded):
 *   k6 run \
 *     -e BASE_URL=http://localhost:5000 \
 *     -e K6_TEST_EMAIL=student@college.edu \
 *     -e K6_TEST_PASSWORD=YourTestPassword \
 *     -e K6_MAX_VUS=20 \
 *     tests/load/k6-authenticated.js
 *
 * Note: Raise RATE_LIMIT_MAX in your test environment before high-VU runs
 * so Express rate limiters do not throttle the synthetic load generator.
 */
const BASE_URL = (__ENV.BASE_URL || 'http://localhost:5000').replace(/\/+$/, '');
const MAX_VUS = Number(__ENV.K6_MAX_VUS || 10);
const STEADY_DURATION = __ENV.K6_DURATION || '30s';

export const options = {
  stages: [
    { duration: '10s', target: Math.max(2, Math.floor(MAX_VUS / 2)) },
    { duration: STEADY_DURATION, target: MAX_VUS },
    { duration: '10s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<500', 'p(99)<1000'],
    http_req_failed: ['rate<0.02'],
    checks: ['rate>0.98'],
  },
};

export function setup() {
  const email = __ENV.K6_TEST_EMAIL;
  const password = __ENV.K6_TEST_PASSWORD;

  if (!email || !password) {
    throw new Error('K6_TEST_EMAIL and K6_TEST_PASSWORD environment variables are required.');
  }

  const loginRes = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({ email, password }),
    { headers: { 'Content-Type': 'application/json' } }
  );

  const ok = check(loginRes, {
    'setup login succeeded (200)': (r) => r.status === 200,
    'setup login issued jwt cookie': (r) => Boolean(r.cookies?.jwt?.[0]?.value),
  });

  if (!ok) {
    throw new Error(`Setup login failed with status ${loginRes.status}: ${loginRes.body}`);
  }

  const jwtCookie = loginRes.cookies.jwt[0].value;
  return { jwtCookie };
}

export default function (data) {
  const params = {
    cookies: { jwt: data.jwtCookie },
    headers: { Accept: 'application/json' },
  };

  group('Authenticated read flow', () => {
    const meRes = http.get(`${BASE_URL}/api/auth/me`, params);
    check(meRes, {
      'auth/me 200': (r) => r.status === 200,
      'auth/me has X-Request-ID': (r) => Boolean(r.headers['X-Request-Id'] || r.headers['x-request-id']),
    });

    const jobsRes = http.get(`${BASE_URL}/api/jobs?page=1&limit=20`, params);
    check(jobsRes, { 'jobs 200': (r) => r.status === 200 });

    const dirRes = http.get(`${BASE_URL}/api/match/directory?page=1&limit=20`, params);
    check(dirRes, { 'directory 200': (r) => r.status === 200 });

    const notifRes = http.get(`${BASE_URL}/api/notifications?page=1&limit=20`, params);
    check(notifRes, { 'notifications 200': (r) => r.status === 200 });
  });

  group('Dependency health', () => {
    const readyRes = http.get(`${BASE_URL}/api/health/ready`);
    check(readyRes, { 'health/ready 200': (r) => r.status === 200 });
  });

  sleep(1);
}
