'use strict';

const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
const express = require('express');

const PORT = Number(process.env.PORT || 4000);
const APP_VERSION = process.env.APP_VERSION || '1.0.0';
const PRIVATE_CHECK_TOKEN = process.env.PRIVATE_CHECK_TOKEN || '';
const OPSPILOT_WEBHOOK_SECRET = process.env.OPSPILOT_WEBHOOK_SECRET || '';
const ENABLE_CHAOS = process.env.ENABLE_CHAOS === 'true';
const CHAOS_KEY = process.env.CHAOS_KEY || '';
const STARTED_AT = Date.now();

const PRODUCTS = [
  { id: 'sku-001', name: 'Mechanical Keyboard', price_usd: 129.0, stock: 24 },
  { id: 'sku-002', name: 'USB-C Dock Pro', price_usd: 89.5, stock: 42 },
  { id: 'sku-003', name: '27-inch IPS Monitor', price_usd: 299.0, stock: 12 },
  { id: 'sku-004', name: 'Noise-Canceling Headset', price_usd: 149.0, stock: 19 },
];

const orders = [];
const webhookLogs = [];
const MAX_WEBHOOK_LOGS = 50;

const chaosState = {
  failMode: false,
  delayMs: 0,
  unhealthyMode: false,
  oomTimer: null,
  oomChunks: [],
  activeCpuWorkers: [],
};

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stopOom() {
  if (chaosState.oomTimer) {
    clearInterval(chaosState.oomTimer);
    chaosState.oomTimer = null;
  }
  chaosState.oomChunks.length = 0;
}

function stopCpuWorkers() {
  while (chaosState.activeCpuWorkers.length > 0) {
    const worker = chaosState.activeCpuWorkers.pop();
    worker.terminate().catch(() => {});
  }
}

const app = express();
app.disable('x-powered-by');

app.use(
  express.json({
    limit: '256kb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// ---------------------------------------------------------------------------
// Health Endpoints
// ---------------------------------------------------------------------------
app.get('/health', async (_req, res) => {
  if (chaosState.delayMs > 0) {
    await sleep(chaosState.delayMs);
  }
  if (true /* SIMULATED_BAD_DEPLOY */ || chaosState.failMode) {
    return res.status(500).json({
      status: 'degraded',
      error: 'chaos_fail_enabled',
      service: 'pulsecart-api',
      version: APP_VERSION,
      timestamp: new Date().toISOString(),
    });
  }
  return res.status(200).json({
    status: 'ok',
    service: 'pulsecart-api',
    version: APP_VERSION,
    uptime_seconds: Math.floor((Date.now() - STARTED_AT) / 1000),
    timestamp: new Date().toISOString(),
  });
});

app.get('/docker-health', (_req, res) => {
  if (chaosState.unhealthyMode) {
    return res.status(500).json({ status: 'unhealthy', error: 'chaos_unhealthy_enabled' });
  }
  return res.status(200).json({ status: 'ok', service: 'pulsecart-api' });
});

app.get('/private-health', (req, res) => {
  const auth = req.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  const token = match ? match[1].trim() : '';
  if (!PRIVATE_CHECK_TOKEN || !safeEqual(token, PRIVATE_CHECK_TOKEN)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  return res.status(200).json({
    status: 'ok',
    scope: 'private',
    service: 'pulsecart-api',
    timestamp: new Date().toISOString(),
  });
});

// ---------------------------------------------------------------------------
// Storefront Demo API
// ---------------------------------------------------------------------------
app.get('/api/products', (_req, res) => {
  res.status(200).json({ version: APP_VERSION, products: PRODUCTS });
});

app.get('/api/orders', (_req, res) => {
  res.status(200).json({ total: orders.length, orders: orders.slice(-20).reverse() });
});

app.post('/api/orders', (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (items.length === 0) {
    return res.status(400).json({ error: 'items array is required' });
  }
  let totalUsd = 0;
  const normalized = [];
  for (const item of items) {
    const prod = PRODUCTS.find((p) => p.id === item?.product_id);
    const qty = Number(item?.quantity);
    if (!prod || !Number.isInteger(qty) || qty < 1 || qty > 20) {
      return res.status(400).json({ error: 'invalid order item' });
    }
    totalUsd += prod.price_usd * qty;
    normalized.push({ product_id: prod.id, name: prod.name, quantity: qty, unit_price_usd: prod.price_usd });
  }
  const order = {
    id: `ord_${crypto.randomBytes(6).toString('hex')}`,
    items: normalized,
    total_usd: Number(totalUsd.toFixed(2)),
    status: 'confirmed',
    created_at: new Date().toISOString(),
  };
  orders.push(order);
  if (orders.length > 200) orders.shift();
  return res.status(201).json(order);
});

// ---------------------------------------------------------------------------
// OpsPilot M6 HMAC Webhook Receiver
// Matches backend/src/services/notificationSender.js:
//   X-OpsPilot-Signature = "sha256=" + HMAC_SHA256(secret, `${X-OpsPilot-Timestamp}.${rawBody}`)
// ---------------------------------------------------------------------------
app.post('/ops-webhook', (req, res) => {
  const rawBody = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body || {});
  const timestamp = req.get('x-opspilot-timestamp') || '';
  const signature = req.get('x-opspilot-signature') || '';
  const deliveryId = req.get('x-opspilot-delivery-id') || '';

  let signatureValid = null;
  if (OPSPILOT_WEBHOOK_SECRET) {
    if (timestamp && signature) {
      const expected =
        'sha256=' +
        crypto.createHmac('sha256', OPSPILOT_WEBHOOK_SECRET).update(`${timestamp}.${rawBody}`).digest('hex');
      signatureValid = safeEqual(signature, expected);
    } else {
      signatureValid = false;
    }
  }

  const entry = {
    delivery_id: deliveryId || null,
    timestamp_header: timestamp || null,
    signature_present: Boolean(signature),
    signature_valid: signatureValid,
    event: req.body?.event || null,
    received_at: new Date().toISOString(),
    incident_title: req.body?.incident?.title || null,
    text: req.body?.text || null,
  };

  webhookLogs.push(entry);
  if (webhookLogs.length > MAX_WEBHOOK_LOGS) webhookLogs.shift();

  console.log(
    JSON.stringify({
      component: 'ops-webhook',
      event: entry.event,
      delivery_id: entry.delivery_id,
      signature_valid: entry.signature_valid,
      received_at: entry.received_at,
    })
  );

  return res.status(200).json({
    received: true,
    signature_valid: entry.signature_valid,
    delivery_id: entry.delivery_id,
  });
});

app.get('/ops-webhook/logs', (_req, res) => {
  res.status(200).json({ count: webhookLogs.length, deliveries: [...webhookLogs].reverse() });
});

// ---------------------------------------------------------------------------
// Chaos Endpoints (Strictly Gated)
// ---------------------------------------------------------------------------
function requireChaos(req, res, next) {
  if (!ENABLE_CHAOS) {
    return res.status(404).json({ error: 'chaos_disabled' });
  }
  const key = req.get('x-chaos-key') || '';
  if (!CHAOS_KEY || !safeEqual(key, CHAOS_KEY)) {
    return res.status(403).json({ error: 'forbidden' });
  }
  return next();
}

app.post('/chaos/fail', requireChaos, (req, res) => {
  chaosState.failMode = Boolean(req.body?.enabled);
  res.status(200).json({ fail_mode: chaosState.failMode });
});

app.post('/chaos/slow', requireChaos, (req, res) => {
  const raw = Number(req.body?.delay_ms ?? 0);
  if (!Number.isFinite(raw) || raw < 0 || raw > 15000) {
    return res.status(400).json({ error: 'delay_ms must be between 0 and 15000' });
  }
  chaosState.delayMs = Math.round(raw);
  res.status(200).json({ delay_ms: chaosState.delayMs });
});

app.post('/chaos/unhealthy', requireChaos, (req, res) => {
  chaosState.unhealthyMode = Boolean(req.body?.enabled);
  res.status(200).json({ unhealthy_mode: chaosState.unhealthyMode });
});

app.post('/chaos/cpu', requireChaos, (req, res) => {
  const rawSec = Number(req.body?.seconds ?? 150);
  if (!Number.isFinite(rawSec) || rawSec < 1 || rawSec > 300) {
    return res.status(400).json({ error: 'seconds must be between 1 and 300' });
  }
  const durationMs = Math.round(rawSec * 1000);
  const code = `
    const end = Date.now() + ${durationMs};
    let x = 0;
    while (Date.now() < end) {
      x += Math.sqrt(Math.random() * 1e6);
    }
  `;
  const worker = new Worker(code, { eval: true });
  chaosState.activeCpuWorkers.push(worker);
  worker.on('exit', () => {
    const idx = chaosState.activeCpuWorkers.indexOf(worker);
    if (idx !== -1) chaosState.activeCpuWorkers.splice(idx, 1);
  });
  return res.status(202).json({ status: 'cpu_burn_started', seconds: rawSec });
});

app.post('/chaos/oom', requireChaos, (_req, res) => {
  if (!chaosState.oomTimer) {
    chaosState.oomTimer = setInterval(() => {
      // Allocate and touch 16 MB chunks so Linux cgroup accounts RSS immediately.
      const chunk = Buffer.alloc(16 * 1024 * 1024, 0xaa);
      chaosState.oomChunks.push(chunk);
    }, 200);
  }
  return res.status(202).json({ status: 'oom_allocation_started', chunks: chaosState.oomChunks.length });
});

app.post('/chaos/crash', requireChaos, (req, res) => {
  const code = Number.isInteger(req.body?.exit_code) ? req.body.exit_code : 1;
  console.error(JSON.stringify({ component: 'chaos', event: 'forced_crash', exit_code: code }));
  res.status(202).json({ status: 'crashing', exit_code: code });
  setTimeout(() => process.exit(code), 100);
});

app.post('/chaos/reset', requireChaos, (_req, res) => {
  chaosState.failMode = false;
  chaosState.delayMs = 0;
  chaosState.unhealthyMode = false;
  stopOom();
  stopCpuWorkers();
  return res.status(200).json({ status: 'reset', fail_mode: false, delay_ms: 0, unhealthy_mode: false });
});

app.use((_req, res) => {
  res.status(404).json({ error: 'not_found' });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(
    JSON.stringify({
      component: 'pulsecart-api',
      event: 'listening',
      port: PORT,
      version: APP_VERSION,
      chaos_enabled: ENABLE_CHAOS,
    })
  );
});

function shutdown(signal) {
  console.log(JSON.stringify({ component: 'pulsecart-api', event: 'shutdown', signal }));
  stopOom();
  stopCpuWorkers();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
