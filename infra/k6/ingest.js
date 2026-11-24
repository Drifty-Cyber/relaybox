// Ingest load test: signed Stripe-style webhooks against one source.
//
//   k6 run -e BASE_URL=http://127.0.0.1:8010 -e INGEST_TOKEN=<40 chars> -e STRIPE_SECRET=whsec_... infra/k6/ingest.js
//
// Each iteration sends a unique event, then a duplicate of it ~20% of the time
// (a provider retry). Checks: every fresh event is 200 with duplicate=false,
// every repeat is 200 with duplicate=true, and nothing 5xx. Raise the source's
// ingest throttles (RELAYBOX_INGEST_PER_TOKEN, RELAYBOX_INGEST_PER_IP) first,
// or the run measures the rate limiter instead of ingest.
import http from 'k6/http';
import { check } from 'k6';
import crypto from 'k6/crypto';
import { Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:8010';
const TOKEN = __ENV.INGEST_TOKEN;
const SECRET = __ENV.STRIPE_SECRET;

const duplicatesAcked = new Counter('duplicates_acked');

export const options = {
  scenarios: {
    ingest: {
      executor: 'ramping-arrival-rate',
      startRate: 20,
      timeUnit: '1s',
      preAllocatedVUs: 50,
      maxVUs: 200,
      stages: [
        { target: 100, duration: '30s' },
        { target: 100, duration: '60s' },
        { target: 0, duration: '10s' },
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<300'],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  if (!TOKEN || !SECRET) {
    throw new Error('Set INGEST_TOKEN and STRIPE_SECRET');
  }
}

function send(body) {
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.hmac('sha256', SECRET, `${t}.${body}`, 'hex');
  return http.post(`${BASE_URL}/api/ingest/${TOKEN}`, body, {
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${t},v1=${sig}` },
  });
}

export default function () {
  const id = `evt_k6_${__VU}_${__ITER}_${Date.now()}`;
  const body = JSON.stringify({ id, type: 'charge.succeeded', data: { object: { amount: 5000 } } });

  const first = send(body);
  check(first, {
    'fresh event acknowledged': (r) => r.status === 200 && r.json('duplicate') === false,
  });

  if (Math.random() < 0.2) {
    const again = send(body);
    const ok = check(again, {
      'provider retry deduped': (r) => r.status === 200 && r.json('duplicate') === true,
    });
    if (ok) duplicatesAcked.add(1);
  }
}
