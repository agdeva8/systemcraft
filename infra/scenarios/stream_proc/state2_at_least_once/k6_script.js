import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const errorRate = new Rate('errors');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '200');
const PRE_ALLOC_VUS = Math.min(100, Math.max(20, Math.ceil(TARGET_RPS * 0.05)));
const MAX_VUS = Math.min(300, Math.max(50, TARGET_RPS));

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
    // Ingest should still mostly succeed — consumer crashes don't affect
    // the produce path. Allow a small error margin for broker startup.
    errors: ['rate<0.05'],
  },
};

export default function () {
  // Empty body triggers dataset replay (round-robin through events.ndjson).
  // Each event is produced to Kafka and the ingest endpoint returns 200
  // immediately (async mode).  Consumer crashes happen on the consume side
  // only — they do NOT affect the produce path.
  const res = http.post(`${BASE_URL}/ingest`, null, {
    headers: { 'Content-Type': 'application/json' },
  });
  const ok = check(res, {
    'status 200': (r) => r.status === 200,
  });
  errorRate.add(!ok);
}
