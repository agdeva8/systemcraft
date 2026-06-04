import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const errorRate = new Rate('errors');
const latencyTrend = new Trend('latency');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '200');
const PRE_ALLOC_VUS = Math.min(100, Math.max(20, Math.ceil(TARGET_RPS * 0.05)));
const MAX_VUS = Math.min(300, Math.max(50, TARGET_RPS));

// Rotate through a pool of client IDs to simulate multi-tenant traffic
const CLIENT_IDS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
let clientIdx = 0;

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
  // state0 expects failures (backend overload) — no thresholds that abort
};

export default function () {
  const client_id = CLIENT_IDS[clientIdx % CLIENT_IDS.length];
  clientIdx++;

  const payload = JSON.stringify({
    client_id: client_id,
    payload: 'test-request',
  });

  const res = http.post(`${BASE_URL}/process`, payload, {
    headers: { 'Content-Type': 'application/json' },
  });

  latencyTrend.add(res.timings.duration);

  // 200 = processed, 429 = rate limited, 503 = backend timeout
  const ok = check(res, {
    'status is ok (200, 429, or 503)': (r) =>
      r.status === 200 || r.status === 429 || r.status === 503,
  });
  errorRate.add(!ok);
}
