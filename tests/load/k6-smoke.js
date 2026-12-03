import http from 'k6/http';
import { check, sleep } from 'k6';

/**
 * AlumniConnect k6 Load Test (Smoke + Ramp Scenario)
 * ──────────────────────────────────────────────────
 * Usage:
 *   k6 run tests/load/k6-smoke.js
 *   k6 run -e BASE_URL=http://localhost:5000 tests/load/k6-smoke.js
 */
export const options = {
  stages: [
    { duration: '15s', target: 25 },
    { duration: '30s', target: 100 },
    { duration: '15s', target: 0 },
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
