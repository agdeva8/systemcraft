import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const errorRate = new Rate('errors');
const feedReadLatency = new Trend('feed_read_latency');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '400');
const PRE_ALLOC_VUS = Math.min(120, Math.max(20, Math.ceil(TARGET_RPS * 0.08)));
const MAX_VUS = Math.min(300, Math.max(50, TARGET_RPS));

function pickAuthor() {
  const r = Math.random();
  if (r < 0.05) return 1;      // 5% celebrity → large fan-out
  if (r < 0.15) return 2;      // 10% popular → moderate fan-out
  if (r < 0.30) return 3;      // 15% average → small fan-out
  return 4 + Math.floor(Math.random() * 1000); // 70% regular users
}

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
    // state2 is the hybrid — eventual consistency with Redis caching.
    // Expect some cache misses and moderate latency during cache rebuild.
    http_req_failed: ['rate<0.10'],
    http_req_duration: ['p(95)<5000'],
    errors: ['rate<0.10'],
  },
};

export default function () {
  // 65% feed reads (fast from Redis cache, moderate on cache miss),
  // 35% post writes (moderate write amplification with FANOUT_HOLD_DELAY_MS=10)
  const isRead = Math.random() < 0.65;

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
      content: `Hybrid-mode post from user ${authorId} at ${new Date().toISOString()}`,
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
