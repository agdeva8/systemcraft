import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const errorRate = new Rate('errors');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '80');
const PRE_ALLOC_VUS = Math.min(100, Math.max(20, Math.ceil(TARGET_RPS * 0.05)));
const MAX_VUS = Math.min(300, Math.max(50, TARGET_RPS));

// Search keywords that exercise the Postgres ILIKE full table scan.
// Varying keywords ensure realistic cache-busting behavior.
const KEYWORDS = [
  'engineer', 'software', 'developer', 'python', 'java', 'react',
  'data', 'cloud', 'devops', 'manager', 'security', 'frontend',
  'backend', 'mobile', 'architect', 'machine learning',
];

export const options = {
  scenarios: {
    load: {
      executor: 'constant-arrival-rate',
      rate: TARGET_RPS,
      timeUnit: '1s',
      duration: '2h',
      preAllocatedVUs: PRE_ALLOC_VUS,
      maxVUs: MAX_VUS,
    },
  },
  // state0 is intentionally a failing state — no thresholds that could abort
};

export default function () {
  const keyword = KEYWORDS[Math.floor(Math.random() * KEYWORDS.length)];
  const res = http.get(`${BASE_URL}/search?q=${encodeURIComponent(keyword)}&limit=20`, {
    timeout: '10s',
  });
  const ok = check(res, {
    'status 200': (r) => r.status === 200,
  });
  errorRate.add(!ok);
}
