import http from 'k6/http';
import { check, sleep } from 'k6';

/**
 * AlumniConnect k6 Load Test (Smoke + Configurable Ramp Scenario)
 * ───────────────────────────────────────────────────────────────
 * Stays within default globalLimiter (300 req/15m) during default smoke runs;
 * set K6_MAX_VUS=100 alongside higher RATE_LIMIT_MAX for full stress tests.
 *
 * Usage:
 *   k6 run tests/load/k6-smoke.js
 *   k6 run -e BASE_URL=http://localhost:5000 -e K6_MAX_VUS=25 tests/load/k6-smoke.js
 */
const MAX_VUS = Number(__ENV.K6_MAX_VUS || 8);

export const options = {
  stages: [
    { duration: '5s', target: Math.max(2, Math.floor(MAX_VUS / 2)) },
    { duration: '10s', target: MAX_VUS },
    { duration: '5s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<400'],
    http_req_failed: ['rate<0.02'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:5000';

export default function () {
  const healthRes = http.get(`${BASE_URL}/api/health`);
  check(healthRes, {
    'health status 200': (r) => r.status === 200,
  });

  const readyRes = http.get(`${BASE_URL}/api/health/ready`);
  check(readyRes, {
    'ready status 200': (r) => r.status === 200,
  });

  const collegesRes = http.get(`${BASE_URL}/api/colleges`);
  check(collegesRes, {
    'colleges status 200': (r) => r.status === 200,
  });

  const jobsRes = http.get(`${BASE_URL}/api/jobs?page=1&limit=20`);
  check(jobsRes, {
    'jobs status 200': (r) => r.status === 200,
  });

  sleep(1);
}
