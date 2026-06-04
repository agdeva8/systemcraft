import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';

const errorRate = new Rate('errors');
const transferLatency = new Trend('transfer_latency', true);
const doubleSpends = new Counter('double_spends');

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '100');
const PRE_ALLOC_VUS = Math.min(50, Math.max(10, Math.ceil(TARGET_RPS * 0.1)));
const MAX_VUS = Math.min(200, Math.max(30, TARGET_RPS));

// Hot accounts to trigger race conditions on
const HOT_ACCOUNTS = ['account_A', 'account_B', 'account_C', 'account_D'];
const COLD_ACCOUNTS = ['account_E', 'account_F', 'account_G', 'account_H', 'account_I', 'account_J'];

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

function randomAccount(fromPool) {
  const pool = fromPool || [...HOT_ACCOUNTS, ...COLD_ACCOUNTS];
  return pool[Math.floor(Math.random() * pool.length)];
}

export default function () {
  // 60% of transfers target hot accounts to create race conditions
  const useHot = Math.random() < 0.6;
  let fromAcct, toAcct;

  if (useHot) {
    fromAcct = randomAccount(HOT_ACCOUNTS);
    toAcct = randomAccount(HOT_ACCOUNTS);
    // Ensure from != to
    let retries = 0;
    while (toAcct === fromAcct && retries < 5) {
      toAcct = randomAccount(HOT_ACCOUNTS);
      retries++;
    }
  } else {
    fromAcct = randomAccount();
    toAcct = randomAccount();
    let retries = 0;
    while (toAcct === fromAcct && retries < 5) {
      toAcct = randomAccount();
      retries++;
    }
  }

  const amount = 1.00 + Math.random() * 5.00;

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
    'status 200': (r) => r.status === 200,
  });

  if (!ok && res.status === 409) {
    // 409 = transfer conflict (double-spend or credit failure)
    try {
      const body = JSON.parse(res.body);
      if (body.detail && body.detail.double_spend) {
        doubleSpends.add(1);
      }
    } catch (e) {}
  }

  errorRate.add(!ok);
}
