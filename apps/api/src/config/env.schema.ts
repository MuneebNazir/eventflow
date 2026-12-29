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
});

export type Env = z.infer<typeof envSchema>;
