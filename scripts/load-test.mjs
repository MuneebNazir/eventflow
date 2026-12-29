#!/usr/bin/env node
// Load test for POST /webhooks/:source. Every request carries a unique,
// correctly signed body (a fresh payload.id), so each one is a new event that
// goes through the full path: signature, Redis SET NX, Postgres insert,
// enqueue, publish. Prints throughput, status codes and latency percentiles.
//
// Usage: node scripts/load-test.mjs [--duration 20] [--connections 50]
//                                   [--source demo] [--url http://localhost:3001]
// Reads WEBHOOK_SECRET_<SOURCE> and API_PORT from .env in the repo root.
// Run it from the repo root with Node 24 (`pnpm load-test` does both).
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import autocannon from 'autocannon';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { values: args } = parseArgs({
  options: {
    duration: { type: 'string', default: '20' },
    connections: { type: 'string', default: '50' },
    source: { type: 'string', default: 'demo' },
    url: {
      type: 'string',
      default: `http://localhost:${process.env.API_PORT ?? '3001'}`,
    },
  },
});

const duration = Number(args.duration);
const connections = Number(args.connections);
const source = args.source;
const secret = process.env[`WEBHOOK_SECRET_${source.toUpperCase()}`];
if (!secret) {
  console.error(`WEBHOOK_SECRET_${source.toUpperCase()} is not set`);
  process.exit(2);
}

const runId = randomUUID().slice(0, 8);
let sequence = 0;

/** Builds one unique, signed request. Called by autocannon for every request. */
function signedRequest(req) {
  sequence += 1;
  const body = JSON.stringify({
    id: `load-${runId}-${sequence}`,
    type: 'lead.created',
    name: 'Load Test',
    email: `load+${sequence}@example.com`,
    company: 'Acme Analytics',
    size: 50,
    message: 'Synthetic lead from scripts/load-test.mjs',
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  return {
    ...req,
    method: 'POST',
    path: `/webhooks/${source}`,
    headers: {
      ...req.headers,
      'content-type': 'application/json',
      'x-timestamp': timestamp,
      'x-signature': `sha256=${signature}`,
    },
    body,
  };
}

/** Nearest-rank percentile of an ascending array. */
function percentile(sorted, p) {
  if (sorted.length === 0) return NaN;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

const latencies = [];
const statusCounts = new Map();

console.log(
  `POST ${args.url}/webhooks/${source}: ${connections} connections for ${duration}s, unique signed bodies`,
);

const instance = autocannon({
  url: args.url,
  connections,
  duration,
  requests: [{ setupRequest: signedRequest }],
});
instance.on('response', (_client, statusCode, _resBytes, responseTime) => {
  latencies.push(responseTime);
  statusCounts.set(statusCode, (statusCounts.get(statusCode) ?? 0) + 1);
});

const result = await instance;
latencies.sort((a, b) => a - b);

const fmt = (ms) => `${ms.toFixed(2)} ms`;
const rows = [
  ['requests', String(latencies.length)],
  ['duration', `${result.duration.toFixed(1)} s`],
  ['throughput', `${(latencies.length / result.duration).toFixed(1)} req/s`],
  [
    'status codes',
    [...statusCounts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([code, n]) => `${code}: ${n}`)
      .join(', '),
  ],
  ['errors / timeouts', `${result.errors} / ${result.timeouts}`],
  ['latency min', fmt(latencies[0] ?? NaN)],
  ['latency p50', fmt(percentile(latencies, 50))],
  ['latency p90', fmt(percentile(latencies, 90))],
  ['latency p95', fmt(percentile(latencies, 95))],
  ['latency p99', fmt(percentile(latencies, 99))],
  ['latency max', fmt(latencies.at(-1) ?? NaN)],
];
const width = Math.max(...rows.map(([k]) => k.length));
console.log('');
console.log(`| ${'metric'.padEnd(width)} | value`);
console.log(`| ${'-'.repeat(width)} | -----`);
for (const [key, value] of rows) console.log(`| ${key.padEnd(width)} | ${value}`);
console.log('');
console.log(
  'Percentiles are nearest-rank over every response time recorded by autocannon (client side, includes the network hop).',
);

const non202 = latencies.length - (statusCounts.get(202) ?? 0);
if (non202 > 0 || result.errors > 0) {
  console.error(`${non202} responses were not 202, ${result.errors} errors`);
  process.exit(1);
}
