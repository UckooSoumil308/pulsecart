#!/usr/bin/env node
/**
 * End-to-end smoke test for PulseCart API (local Docker or native).
 * Verifies /health, /docker-health, /private-health, /api/products, /api/orders,
 * /ops-webhook HMAC verification (`${timestamp}.${rawBody}`), and /chaos gating.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const BASE = (process.env.PULSECART_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const PRIVATE_TOKEN = process.env.PRIVATE_CHECK_TOKEN || 'pulsecart-local-bearer-token-32chars';
const WEBHOOK_SECRET = process.env.OPSPILOT_WEBHOOK_SECRET || 'pulsecart-opspilot-hmac-secret-32chars';
const CHAOS_KEY = process.env.CHAOS_KEY || 'pulsecart-chaos-test-key';

let passed = 0;
function check(name, cond) {
  assert.ok(cond, `FAILED: ${name}`);
  passed++;
  console.log(`[PASS] ${name}`);
}

async function main() {
  // 1. /health
  const h = await fetch(`${BASE}/health`);
  const hj = await h.json();
  check('/health returns 200 ok', h.status === 200 && hj.status === 'ok' && hj.service === 'pulsecart-api');

  // 2. /docker-health
  const dh = await fetch(`${BASE}/docker-health`);
  const dhj = await dh.json();
  check('/docker-health returns 200 ok', dh.status === 200 && dhj.status === 'ok');

  // 3. /private-health auth
  const phBad = await fetch(`${BASE}/private-health`);
  check('/private-health rejects missing Bearer token with 401', phBad.status === 401);
  const phGood = await fetch(`${BASE}/private-health`, {
    headers: { Authorization: `Bearer ${PRIVATE_TOKEN}` },
  });
  check('/private-health accepts valid Bearer token with 200', phGood.status === 200);

  // 4. /api/products & /api/orders
  const prodRes = await fetch(`${BASE}/api/products`);
  const prodJson = await prodRes.json();
  check('/api/products returns demo products', prodRes.status === 200 && prodJson.products?.length >= 3);
  const ordRes = await fetch(`${BASE}/api/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [{ product_id: prodJson.products[0].id, quantity: 2 }] }),
  });
  const ordJson = await ordRes.json();
  check('/api/orders creates order (201)', ordRes.status === 201 && typeof ordJson.id === 'string');

  // 5. /ops-webhook HMAC verification (matches OpsPilot notificationSender.js)
  const payload = JSON.stringify({ version: 1, event: 'test', text: 'OpsPilot test notification', delivery_id: 'dlv_smoke_1' });
  const ts = String(Math.floor(Date.now() / 1000));
  const validSig = 'sha256=' + crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${ts}.${payload}`).digest('hex');

  const whGood = await fetch(`${BASE}/ops-webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-OpsPilot-Timestamp': ts,
      'X-OpsPilot-Signature': validSig,
      'X-OpsPilot-Delivery-Id': 'dlv_smoke_1',
    },
    body: payload,
  });
  const whGoodJson = await whGood.json();
  check('/ops-webhook verifies valid HMAC signature', whGood.status === 200 && whGoodJson.signature_valid === true);

  const whBad = await fetch(`${BASE}/ops-webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-OpsPilot-Timestamp': ts,
      'X-OpsPilot-Signature': 'sha256=deadbeef',
      'X-OpsPilot-Delivery-Id': 'dlv_smoke_2',
    },
    body: payload,
  });
  const whBadJson = await whBad.json();
  check('/ops-webhook rejects invalid HMAC signature', whBad.status === 200 && whBadJson.signature_valid === false);

  const logsRes = await fetch(`${BASE}/ops-webhook/logs`);
  const logsJson = await logsRes.json();
  check('/ops-webhook/logs returns recorded deliveries', logsRes.status === 200 && logsJson.count >= 2);

  // 6. Chaos gating + /chaos/fail toggle + reset
  const chaosUnauth = await fetch(`${BASE}/chaos/fail`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  check('/chaos/fail rejects missing x-chaos-key with 403', chaosUnauth.status === 403);

  const chaosOn = await fetch(`${BASE}/chaos/fail`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-chaos-key': CHAOS_KEY },
    body: JSON.stringify({ enabled: true }),
  });
  check('/chaos/fail enables fail mode', chaosOn.status === 200);

  const hFail = await fetch(`${BASE}/health`);
  check('/health returns 500 when failMode enabled', hFail.status === 500);

  const chaosReset = await fetch(`${BASE}/chaos/reset`, {
    method: 'POST',
    headers: { 'x-chaos-key': CHAOS_KEY },
  });
  check('/chaos/reset succeeds', chaosReset.status === 200);

  const hBack = await fetch(`${BASE}/health`);
  check('/health recovers to 200 after reset', hBack.status === 200);

  console.log(`\nResults: ${passed} passed, 0 failed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
