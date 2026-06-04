import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const errorRate = new Rate('errors');
const feedReadLatency = new Trend('feed_read_latency');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '300');
const PRE_ALLOC_VUS = Math.min(100, Math.max(20, Math.ceil(TARGET_RPS * 0.08)));
const MAX_VUS = Math.min(300, Math.max(50, TARGET_RPS));

function pickAuthor() {
  const r = Math.random();
  if (r < 0.05) return 1;
  if (r < 0.20) return 2;
  if (r < 0.35) return 3;
  return 4 + Math.floor(Math.random() * 1000);
}

// Feed readers: users 4-1003, all following celebrity (1000 follows each)
// In fan-out-on-read mode, each feed read queries posts from all followed users
function pickReader() {
  return 4 + Math.floor(Math.random() * 1000);
}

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
    // state1 intentionally shows slow reads under load.
    // Wide thresholds let k6 run through the failure.
    http_req_failed: ['rate<0.15'],
    http_req_duration: ['p(95)<10000'],
    errors: ['rate<0.15'],
  },
};

export default function () {
  // 70% feed reads (expensive in fan-out-on-read), 30% post writes (cheap)
  const isRead = Math.random() < 0.7;

  if (isRead) {
    const userId = pickReader();
    const res = http.get(`${BASE_URL}/feed/${userId}?limit=20`);
    const ok = check(res, {
      'feed status 200': (r) => r.status === 200,
    });
    errorRate.add(!ok);
    if (res.timings) {
      feedReadLatency.add(res.timings.duration);
    }
  } else {
    const authorId = pickAuthor();
    const payload = JSON.stringify({
      user_id: authorId,
      content: `Read-mode post from user ${authorId} at ${new Date().toISOString()}`,
    });
    const res = http.post(`${BASE_URL}/posts`, payload, {
      headers: { 'Content-Type': 'application/json' },
    });
    const ok = check(res, {
      'post status 200': (r) => r.status === 200,
    });
    errorRate.add(!ok);
  }
}
