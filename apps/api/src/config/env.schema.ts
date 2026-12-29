import { EVENT_UPDATES_CHANNEL } from '@eventflow/shared';
import { z } from 'zod';

/** "true" or "false", nothing else. */
const booleanString = z
  .enum(['true', 'false'], { error: 'must be "true" or "false"' })
  .transform((value) => value === 'true');

const port = z.coerce.number().int().min(1).max(65_535);

/** Signing secrets are compared in constant time; short ones are guessable. */
const secret = z.string().min(16, 'must be at least 16 characters');

const redisUrl = z
  .url()
  .refine((value) => /^rediss?:\/\//.test(value), 'must be a redis:// URL');

/**
 * Environment variables used by the API and the worker. Validated once at
 * boot by ConfigModule (src/config/config.module.ts); a missing or invalid
 * value stops the process before it listens. Every variable is documented in
 * .env.example.
 */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  PORT: port.default(3001),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  DATABASE_URL: z
    .url()
    .refine(
      (value) => /^postgres(ql)?:\/\//.test(value),
      'must be a postgresql:// URL',
    ),
  REDIS_URL: redisUrl,
  DEMO_MODE: booleanString,
  ADMIN_TOKEN: secret,
  BACKOFF_BASE_MS: z.coerce.number().int().positive().default(2000),
  WEBHOOK_SECRET_DEMO: secret,
  WEBHOOK_SECRET_CRM: secret,
  // n8n bridge (worker). Inside compose N8N_URL is http://n8n:5678.
  N8N_URL: z.url().default('http://localhost:5678'),
  N8N_SHARED_SECRET: secret,
  N8N_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  // Worker process.
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
  WORKER_METRICS_PORT: port.default(9100),
  // Dashboard API (session 4).
  /** Origin allowed by CORS (the web app). */
  WEB_ORIGIN: z.url().default('http://localhost:3000'),
  /** Open GET /api/stream connections per API process; 503 above it. */
  STREAM_MAX_CLIENTS: z.coerce.number().int().min(1).default(200),
  /** POST /api/simulate calls per UTC day, all callers together (demo mode). */
  SIMULATE_DAILY_CAP: z.coerce.number().int().min(1).default(500),
  /**
   * Pub/sub channel for status changes. Leave unset: the spec's channel is
   * eventflow:updates. Pub/sub ignores the Redis db index, so the test suite
   * sets its own channel (test/test-env.ts) to keep test traffic out of a
   * dashboard connected to the same Redis server.
   */
  EVENT_UPDATES_CHANNEL: z
    .string()
    .regex(/^[\w:.-]{1,100}$/, 'letters, digits and : . - _ only')
    .default(EVENT_UPDATES_CHANNEL),
});

export type Env = z.infer<typeof envSchema>;
