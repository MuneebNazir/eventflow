#!/usr/bin/env node
// Measures end-to-end processing latency: webhook received -> SUCCEEDED, as
// the worker records it in events.latency_ms (completed_at - received_at).
//
// Sends --count signed webhooks (unique payload.id, so each is a new event)
// at a steady --rate per second through the running stack, waits until every
// one is SUCCEEDED or DEAD, then reads the percentiles from the events table
// for exactly these events (their idempotency keys share a run prefix).
// Deletes the run's events, jobs and idempotency keys afterwards unless
// --keep.
//
// Usage: node scripts/measure-latency.mjs [--count 200] [--rate 20]
//                                         [--url http://127.0.0.1:3001] [--keep]
// Reads WEBHOOK_SECRET_DEMO, API_PORT, DATABASE_URL and REDIS_URL from .env.
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { values: args } = parseArgs({
  options: {
    count: { type: 'string', default: '200' },
    rate: { type: 'string', default: '20' },
    url: { type: 'string', default: `http://127.0.0.1:${process.env.API_PORT ?? '3001'}` },
    keep: { type: 'boolean', default: false },
  },
});
const count = Number(args.count);
const rate = Number(args.rate);
const secret = process.env.WEBHOOK_SECRET_DEMO;
if (!secret || !process.env.DATABASE_URL) {
  console.error('WEBHOOK_SECRET_DEMO and DATABASE_URL must be set (.env)');
  process.exit(2);
}

const runId = randomUUID().slice(0, 8);
const keyPrefix = `latency-${runId}-`;
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });

async function send(n) {
  const body = JSON.stringify({
    id: `${keyPrefix}${n}`,
    type: 'lead.created',
    name: 'Ada Lovelace',
    email: 'ada@analytical.example.com',
    company: 'Analytical Engines',
    size: 120,
    budget: '20000 USD',
    message: 'We would like pricing for 50 seats.',
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  const response = await fetch(`${args.url}/webhooks/demo`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Timestamp': timestamp,
      'X-Signature': `sha256=${signature}`,
    },
    body,
  });
  await response.arrayBuffer();
  return response.status;
}

console.log(`run ${runId}: sending ${count} webhooks at ${rate}/s to ${args.url}`);
const started = Date.now();
const sends = [];
for (let n = 0; n < count; n += 1) {
  const due = started + (n * 1000) / rate;
  const wait = due - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  sends.push(send(n));
}
const statuses = await Promise.all(sends);
const accepted = statuses.filter((s) => s === 202).length;
console.log(`sent in ${((Date.now() - started) / 1000).toFixed(1)} s, ${accepted}/${count} answered 202`);

const like = `${keyPrefix}%`;
const deadline = Date.now() + 120_000;
for (;;) {
  const { rows } = await db.query(
    `SELECT count(*) FILTER (WHERE status IN ('SUCCEEDED', 'DEAD'))::int AS done
       FROM events WHERE source = 'demo' AND idempotency_key LIKE $1`,
    [like],
  );
  if (rows[0].done >= accepted) break;
  if (Date.now() > deadline) {
    console.error(`timed out: ${rows[0].done}/${accepted} finished`);
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

const { rows } = await db.query(
  `SELECT count(*)::int AS events,
          min(latency_ms) AS min,
          percentile_disc(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50,
          percentile_disc(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95,
          percentile_disc(0.99) WITHIN GROUP (ORDER BY latency_ms) AS p99,
          max(latency_ms) AS max,
          round(avg(latency_ms))::int AS mean
     FROM events
    WHERE source = 'demo' AND idempotency_key LIKE $1 AND status = 'SUCCEEDED'`,
  [like],
);
const r = rows[0];
const { rows: all } = await db.query(
  `SELECT count(*)::int AS events,
          count(*) FILTER (WHERE status = 'SUCCEEDED')::int AS succeeded,
          count(*) FILTER (WHERE status = 'DEAD')::int AS dead,
          count(*) FILTER (WHERE attempt_count > 1)::int AS retried
     FROM events WHERE source = 'demo' AND idempotency_key LIKE $1`,
  [like],
);
console.log(
  `events: ${all[0].events}, succeeded: ${all[0].succeeded}, dead: ${all[0].dead}, retried: ${all[0].retried}`,
);
console.log(
  `received -> SUCCEEDED (events.latency_ms, ${r.events} events): ` +
    `min ${r.min} ms, p50 ${r.p50} ms, p95 ${r.p95} ms, p99 ${r.p99} ms, max ${r.max} ms, mean ${r.mean} ms`,
);
// Where the time went: the successful attempt (event_attempts.duration_ms,
// from the moment the worker picks the job up: load the row, mark it
// PROCESSING, call n8n) and the queue wait from received to that moment.
const { rows: parts } = await db.query(
  `SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY a.duration_ms) AS call_p50,
          percentile_disc(0.95) WITHIN GROUP (ORDER BY a.duration_ms) AS call_p95,
          round(percentile_disc(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM a.started_at - e.received_at) * 1000))::int AS wait_p50,
          round(percentile_disc(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM a.started_at - e.received_at) * 1000))::int AS wait_p95
     FROM events e JOIN event_attempts a ON a.event_id = e.id
    WHERE e.source = 'demo' AND e.idempotency_key LIKE $1 AND a.outcome = 'SUCCEEDED'`,
  [like],
);
const q = parts[0];
console.log(
  `of which: attempt (mark PROCESSING + n8n call) p50 ${q.call_p50} ms, p95 ${q.call_p95} ms; ` +
    `received -> job picked up p50 ${q.wait_p50} ms, p95 ${q.wait_p95} ms`,
);
console.log('percentiles: percentile_disc (nearest rank) in Postgres');

if (args.keep) {
  console.log(`--keep: rows left in place (idempotency keys ${like})`);
} else {
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
  const queue = new Queue('events', { connection: { url: process.env.REDIS_URL ?? 'redis://localhost:6379' } });
  const { rows: ids } = await db.query(
    `SELECT id, idempotency_key FROM events WHERE source = 'demo' AND idempotency_key LIKE $1`,
    [like],
  );
  for (const row of ids) {
    await redis.del(`idem:demo:${row.idempotency_key}`);
    await queue.remove(`${row.id}_0`).catch(() => 0);
  }
  await db.query(`DELETE FROM events WHERE source = 'demo' AND idempotency_key LIKE $1`, [like]);
  console.log(`cleaned up ${ids.length} events, their jobs and idempotency keys`);
  await queue.close();
  redis.disconnect();
}
await db.end();
