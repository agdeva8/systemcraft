import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const errorRate = new Rate('errors');
const latencyTrend = new Trend('latency');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '300');
const PRE_ALLOC_VUS = Math.min(200, Math.max(50, Math.ceil(TARGET_RPS * 0.1)));
const MAX_VUS = Math.min(400, Math.max(100, Math.ceil(TARGET_RPS * 1.2)));

// With sliding window limit=100 and TARGET_RPS=300, many requests should be
// rate-limited (429). But due to race conditions in the non-atomic
// ZADD+ZREMRANGEBYSCORE+ZCARD sequence, the effective rate through the
// limiter can exceed 100/s — the intended failure mode.
//
// Using a single client ID concentrates all traffic to maximize race window.
const CLIENT_IDS = ['alpha', 'beta'];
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
    errors: ['rate<0.02'],
  },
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

  const ok = check(res, {
    'status is ok (200 or 429)': (r) =>
      r.status === 200 || r.status === 429,
  });
  errorRate.add(!ok);
}
