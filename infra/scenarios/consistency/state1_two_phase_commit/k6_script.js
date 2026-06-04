import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const errorRate = new Rate('errors');
const transferLatency = new Trend('transfer_latency', true);

const BASE_URL = __ENV.TARGET_URL || 'http://localhost:8080';
const TARGET_RPS = parseInt(__ENV.K6_RPS || '150');
const PRE_ALLOC_VUS = Math.min(80, Math.max(15, Math.ceil(TARGET_RPS * 0.12)));
const MAX_VUS = Math.min(200, Math.max(50, TARGET_RPS));

// 70% contention on 4 hot accounts — deliberate lock contention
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
  thresholds: {
    'transfer_latency': ['p(99)>200'],
  },
};

function randomAccount(pool) {
  return pool[Math.floor(Math.random() * pool.length)];
}

export default function () {
  // 70% of transfers hit hot accounts → lock contention
  let fromAcct, toAcct;
  if (Math.random() < 0.7) {
    fromAcct = randomAccount(HOT_ACCOUNTS);
    toAcct = randomAccount(HOT_ACCOUNTS);
    let retries = 0;
    while (toAcct === fromAcct && retries < 10) {
      toAcct = randomAccount(HOT_ACCOUNTS);
      retries++;
    }
  } else {
    fromAcct = randomAccount(COLD_ACCOUNTS);
    toAcct = randomAccount(COLD_ACCOUNTS);
    let retries = 0;
    while (toAcct === fromAcct && retries < 5) {
      toAcct = randomAccount(COLD_ACCOUNTS);
      retries++;
    }
  }

  const amount = 1.00 + Math.random() * 10.00;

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

  if (!ok) {
    // 409 = lock timeout or pool exhaustion from contention
    console.log(`Transfer failed (${res.status}): ${fromAcct} -> ${toAcct}`);
  }

  errorRate.add(!ok);
}
