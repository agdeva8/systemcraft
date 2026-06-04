import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const errorRate = new Rate('errors');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '300');
const PRE_ALLOC_VUS = Math.min(100, Math.max(20, Math.ceil(TARGET_RPS * 0.08)));
const MAX_VUS = Math.min(300, Math.max(50, TARGET_RPS));

// User distribution for realistic fan-out simulation:
// - user 1 (celebrity): ~1000 followers — posting here creates massive write amplification
// - user 2 (popular): ~500 followers
// - user 3 (average): ~100 followers
// - users 4-1003: regular users, mostly readers
// 80% of posts come from regular users (low amplification), 15% from popular, 5% from celebrity
function pickAuthor() {
  const r = Math.random();
  if (r < 0.05) return 1;      // 5% celebrity → massive fan-out
  if (r < 0.20) return 2;      // 15% popular → moderate fan-out
  if (r < 0.35) return 3;      // 15% average → low fan-out
  return 4 + Math.floor(Math.random() * 1000); // 65% regular users → minimal fan-out
}

// Feed readers: mostly regular users (4-1003) who follow celebrity/popular users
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
    // state0 is intentionally demonstrating pool exhaustion from write amplification.
    // Wide thresholds let k6 run through the failure rather than aborting,
    // so users can observe db_connections_waiting climbing and latency spiking.
    http_req_failed: ['rate<0.25'],
    http_req_duration: ['p(95)<10000'],
    errors: ['rate<0.25'],
  },
};

export default function () {
  // 60% feed reads (fast in fan-out-on-write mode), 40% post writes
  const isRead = Math.random() < 0.6;

  if (isRead) {
    const userId = pickReader();
    const res = http.get(`${BASE_URL}/feed/${userId}?limit=20`);
    const ok = check(res, {
      'feed status 200': (r) => r.status === 200,
    });
    errorRate.add(!ok);
  } else {
    const authorId = pickAuthor();
    const payload = JSON.stringify({
      user_id: authorId,
      content: `Load test post from user ${authorId} at ${new Date().toISOString()}`,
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
