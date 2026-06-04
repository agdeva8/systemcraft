import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';

const errorRate = new Rate('errors');
const transferLatency = new Trend('transfer_latency', true);
const compensatedTransfers = new Counter('compensated_transfers');
const sagaFailures = new Counter('saga_failures');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '80');
const PRE_ALLOC_VUS = Math.min(50, Math.max(10, Math.ceil(TARGET_RPS * 0.1)));
const MAX_VUS = Math.min(150, Math.max(30, TARGET_RPS));

// All accounts — no hot account bias needed for saga pattern demonstration
const ACCOUNTS = [
  'account_A', 'account_B', 'account_C', 'account_D', 'account_E',
  'account_F', 'account_G', 'account_H', 'account_I', 'account_J',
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
};

function randomAccount() {
  return ACCOUNTS[Math.floor(Math.random() * ACCOUNTS.length)];
}

export default function () {
  let fromAcct = randomAccount();
  let toAcct = randomAccount();
  let retries = 0;
  while (toAcct === fromAcct && retries < 10) {
    toAcct = randomAccount();
    retries++;
  }

  const amount = 1.00 + Math.random() * 20.00;

  const payload = JSON.stringify({
    from_account: fromAcct,
    to_account: toAcct,
    amount: Math.round(amount * 100) / 100,
  });

  const res = http.post(`${BASE_URL}/transfer`, payload, {
    headers: { 'Content-Type': 'application/json' },
  });

  transferLatency.add(res.timings.duration);

  const ok = check(res, {
    'status 200 or compensated': (r) => r.status === 200 || r.status === 409,
  });

  if (res.status === 409) {
    // 409 = compensated transfer (credit step failed, debit reversed)
    try {
      const body = JSON.parse(res.body);
      if (body.detail && body.detail.status === 'compensated') {
        compensatedTransfers.add(1);
      } else if (body.detail && body.detail.compensation_failed) {
        sagaFailures.add(1);
      }
    } catch (e) {}
  }

  errorRate.add(!ok);
}
