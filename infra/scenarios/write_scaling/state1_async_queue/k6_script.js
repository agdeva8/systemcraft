import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const errorRate = new Rate('errors');
const writeLatency = new Trend('write_latency');
const readLatency = new Trend('read_latency');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '2000');
const PRE_ALLOC_VUS = Math.min(200, Math.max(50, Math.ceil(TARGET_RPS * 0.05)));
const MAX_VUS = Math.min(500, Math.max(100, TARGET_RPS));

let PASTE_IDS = [];

const CONTENT_TEMPLATES = [
  'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt.',
  'The quick brown fox jumps over the lazy dog. A journey of a thousand miles begins with a single step.',
  'System design is the process of defining the architecture, components, modules, interfaces, and data.',
  'async function processBatch(items) { const results = await Promise.all(items.map(item => transform(item))); }',
  '# Distributed Systems\n\nDistributed systems are hard.\n\n## Failure Modes\n- Network partitions\n- Clock skew\n- Process pauses',
  '{"event": "page_view", "user_id": "abc123", "timestamp": "2024-01-15T10:30:00Z", "metadata": {"browser": "Chrome"}}',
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
  thresholds: {
    // state1_async_queue: writes return immediately via Redis queue.
    // Expect low latency, no errors, queue drains in steady state.
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<200'],
    'write_latency': ['p(99)<50'],
  },
};

export function setup() {
  const ids = [];
  for (let i = 0; i < 200; i++) {
    const content = CONTENT_TEMPLATES[i % CONTENT_TEMPLATES.length] + ' ' + Math.random();
    const payload = JSON.stringify({
      content: content,
      title: `Warmup paste ${i}`,
    });
    const res = http.post(`${BASE_URL}/paste`, payload, {
      headers: { 'Content-Type': 'application/json' },
    });
    if (res.status === 200) {
      try {
        const body = JSON.parse(res.body);
        if (body.paste_id) ids.push(body.paste_id);
      } catch (e) { /* ignore */ }
    }
  }
  console.log(`Warmup complete: created ${ids.length} pastes`);
  return { ids: ids };
}

export default function (data) {
  if (data && data.ids && data.ids.length > 0 && PASTE_IDS.length === 0) {
    PASTE_IDS = data.ids;
  }

  const isWrite = Math.random() < 0.85;

  if (isWrite) {
    const contentIdx = Math.floor(Math.random() * CONTENT_TEMPLATES.length);
    const content = CONTENT_TEMPLATES[contentIdx] + '\n' + Date.now();
    const payload = JSON.stringify({
      content: content,
      title: `Paste ${Math.floor(Math.random() * 100000)}`,
    });

    const res = http.post(`${BASE_URL}/paste`, payload, {
      headers: { 'Content-Type': 'application/json' },
    });

    const ok = check(res, {
      'write_status is 200': (r) => r.status === 200,
      'write_is_queued': (r) => {
        try { return JSON.parse(r.body).write_mode === 'async'; } catch (e) { return false; }
      },
    });
    errorRate.add(!ok);
    writeLatency.add(res.timings.duration);

    if (res.status === 200) {
      try {
        const body = JSON.parse(res.body);
        if (body.paste_id) {
          PASTE_IDS.push(body.paste_id);
          if (PASTE_IDS.length > 500) PASTE_IDS.shift();
        }
      } catch (e) { /* ignore */ }
    }
  } else {
    if (PASTE_IDS.length === 0) return;
    const pasteId = PASTE_IDS[Math.floor(Math.random() * PASTE_IDS.length)];
    const res = http.get(`${BASE_URL}/paste/${pasteId}`);
    const ok = check(res, {
      'read_status is 200 or 404': (r) => r.status === 200 || r.status === 404,
    });
    errorRate.add(!ok);
    readLatency.add(res.timings.duration);
  }
}

export function teardown() {
  console.log('Load test complete');
}
