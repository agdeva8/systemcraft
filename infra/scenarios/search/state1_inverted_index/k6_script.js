import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const errorRate = new Rate('errors');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '200');
const PRE_ALLOC_VUS = Math.min(100, Math.max(20, Math.ceil(TARGET_RPS * 0.05)));
const MAX_VUS = Math.min(300, Math.max(50, TARGET_RPS));

// Search keywords that exercise ES inverted index with relevance scoring
const KEYWORDS = [
  'engineer', 'software', 'developer', 'python', 'java', 'react',
  'data', 'cloud', 'devops', 'manager', 'security', 'frontend',
  'backend', 'mobile', 'architect', 'machine learning',
  'blockchain', 'rust', 'typescript', 'golang',
];

// Interleave search-only with a small percentage of job creation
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
    errors: ['rate<0.01'],
  },
};

export default function () {
  // 95% searches, 5% job creation
  if (Math.random() < 0.95) {
    const keyword = KEYWORDS[Math.floor(Math.random() * KEYWORDS.length)];
    const res = http.get(`${BASE_URL}/search?q=${encodeURIComponent(keyword)}&limit=20`, {
      timeout: '5s',
    });
    const ok = check(res, {
      'status 200': (r) => r.status === 200,
    });
    errorRate.add(!ok);
  } else {
    const title = `Test Job ${Date.now()}`;
    const res = http.post(`${BASE_URL}/jobs`, JSON.stringify({
      title: title,
      company: 'TestCo',
      location: 'Remote',
      description: 'A test job listing for load testing purposes',
      salary_range: '$100k - $150k',
    }), {
      headers: { 'Content-Type': 'application/json' },
      timeout: '5s',
    });
    const ok = check(res, {
      'status 200': (r) => r.status === 200,
    });
    errorRate.add(!ok);
  }
}
