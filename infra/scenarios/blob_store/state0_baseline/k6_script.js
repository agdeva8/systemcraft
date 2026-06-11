import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const errorRate = new Rate('errors');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '30');
const PRE_ALLOC_VUS = Math.min(100, Math.max(10, Math.ceil(TARGET_RPS * 0.1)));
const MAX_VUS = Math.min(200, Math.max(30, TARGET_RPS));

// Simulate file payloads of 512KB-5MB to trigger memory pressure
function randomPayload(sizeBytes) {
  const buf = new ArrayBuffer(sizeBytes);
  const view = new Uint8Array(buf);
  for (let i = 0; i < view.length; i += 64) {
    view[i] = (i * 31 + 17) % 256;
  }
  return buf;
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
    http_req_failed: ['rate<0.30'],
    http_req_duration: ['p(95)<10000'],
    errors: ['rate<0.30'],
  },
};

export default function () {
  const sizeKb = 512 + Math.floor(Math.random() * 1536); // 512KB — 2MB
  const sizeBytes = sizeKb * 1024;
  const payload = randomPayload(sizeBytes);
  const filename = `loadtest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.bin`;

  const res = http.post(`${BASE_URL}/upload`, {
    file: http.file(payload, filename, 'application/octet-stream'),
  }, {
    timeout: '30s',
  });

  const ok = check(res, {
    'status 200 or 413': (r) => r.status === 200 || r.status === 413,
  });
  errorRate.add(!ok);
}
