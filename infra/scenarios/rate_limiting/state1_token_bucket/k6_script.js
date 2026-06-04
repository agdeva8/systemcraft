import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const errorRate = new Rate('errors');
const latencyTrend = new Trend('latency');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '200');
const PRE_ALLOC_VUS = Math.min(100, Math.max(20, Math.ceil(TARGET_RPS * 0.05)));
const MAX_VUS = Math.min(300, Math.max(50, TARGET_RPS));

// Rotate through client IDs. With 6 clients at 200 rps, each gets ~33 req/s.
// Token bucket allows 50 req/s/client, so all should pass in steady state.
// BUT: at fixed-window boundaries, a single client can burst > 50.
// To expose this, one client ID gets disproportionate traffic via weighting.
const CLIENT_IDS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
// 'alpha' appears 3x more often — at 200 rps, alpha gets ~50 req/s
// which is right at the limit. At window boundaries, alpha bursts through.
const WEIGHTED_CLIENTS = ['alpha', 'alpha', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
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
  thresholds: {
    // In state1, all responses should be valid HTTP codes (200 or 429)
    errors: ['rate<0.01'],
  },
};

export default function () {
  const client_id = WEIGHTED_CLIENTS[clientIdx % WEIGHTED_CLIENTS.length];
  clientIdx++;

  const payload = JSON.stringify({
    client_id: client_id,
    payload: 'test-request',
  });

  const res = http.post(`${BASE_URL}/process`, payload, {
    headers: { 'Content-Type': 'application/json' },
  });

  latencyTrend.add(res.timings.duration);

  const ok = check(res, {
    'status is ok (200 or 429)': (r) =>
      r.status === 200 || r.status === 429,
  });
  errorRate.add(!ok);
}
