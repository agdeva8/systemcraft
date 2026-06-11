import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const errorRate = new Rate('errors');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '150');
const PRE_ALLOC_VUS = Math.min(100, Math.max(20, Math.ceil(TARGET_RPS * 0.05)));
const MAX_VUS = Math.min(300, Math.max(50, TARGET_RPS));

const FILENAMES = [
  'report.pdf', 'image.png', 'data.csv', 'archive.zip',
  'video.mp4', 'document.docx', 'spreadsheet.xlsx', 'photo.jpg',
  'backup.tar.gz', 'logfile.txt',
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
    errors: ['rate<0.02'],
    http_req_duration: ['p(95)<1000'],
  },
};

export default function () {
  const isGenerateUrl = Math.random() < 0.70;
  const isDownload = Math.random() < 0.20;
  const isList = !isGenerateUrl && !isDownload;

  if (isGenerateUrl) {
    const filename = FILENAMES[Math.floor(Math.random() * FILENAMES.length)];
    const res = http.post(
      `${BASE_URL}/generate-upload-url?filename=${encodeURIComponent(filename)}&content_type=application%2Foctet-stream`,
      null,
      {
        headers: { 'Content-Type': 'application/json' },
        timeout: '5s',
      }
    );
    const ok = check(res, {
      'status 200': (r) => r.status === 200,
      'has upload_url': (r) => {
        try { return !!JSON.parse(r.body).upload_url; } catch (e) { return false; }
      },
    });
    errorRate.add(!ok);
  } else if (isDownload) {
    // In CDN mode, downloads return a redirect JSON
    const randomKey = `${Math.random().toString(36).slice(2, 10)}/${FILENAMES[Math.floor(Math.random() * FILENAMES.length)]}`;
    const res = http.get(`${BASE_URL}/download/${encodeURIComponent(randomKey)}`, {
      timeout: '5s',
    });
    const ok = check(res, {
      'status 200 or 404': (r) => r.status === 200 || r.status === 404,
      'is redirect on 200': (r) => {
        if (r.status !== 200) return true;
        try { return JSON.parse(r.body).status === 'redirect'; } catch (e) { return false; }
      },
    });
    errorRate.add(!ok);
  } else {
    const res = http.get(`${BASE_URL}/blobs?limit=20`, { timeout: '5s' });
    const ok = check(res, { 'status 200': (r) => r.status === 200 });
    errorRate.add(!ok);
  }
}
