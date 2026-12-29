import { config } from 'dotenv';

/**
 * Environment of the e2e suite (`pnpm --filter @eventflow/api test:e2e`).
 *
 * Unlike the integration tests, the e2e suite boots nothing itself. It talks
 * to the running Docker stack (`docker compose up -d --build`): HTTP to the
 * api container, and Postgres and Redis through the host-side URLs in the
 * root .env, the same ones the containers use. The real worker and the real
 * n8n workflow process every event. Each test deletes the rows, idempotency
 * keys and jobs it created.
 */
export interface E2eEnvironment {
  /** api container, e.g. http://127.0.0.1:3001. */
  apiUrl: string;
  /** Worker metrics/health server, e.g. http://127.0.0.1:9100. */
  workerUrl: string;
  databaseUrl: string;
  redisUrl: string;
  webhookSecretDemo: string;
}

export function e2eEnvironment(): E2eEnvironment {
  config({ path: ['../../.env', '.env'], quiet: true });
  const required = (name: string): string => {
    const value = process.env[name];
    if (!value) {
      throw new Error(`${name} must be set (root .env, see .env.example)`);
    }
    return value;
  };
  // 127.0.0.1 rather than localhost: on a machine where another dev server
  // listens on [::1] for the same port, localhost can reach that one.
  const apiPort = process.env.API_PORT ?? '3001';
  const workerPort = process.env.WORKER_METRICS_PORT ?? '9100';
  return {
    apiUrl: process.env.E2E_API_URL ?? `http://127.0.0.1:${apiPort}`,
    workerUrl: process.env.E2E_WORKER_URL ?? `http://127.0.0.1:${workerPort}`,
    databaseUrl: required('DATABASE_URL'),
    redisUrl: required('REDIS_URL'),
    webhookSecretDemo: required('WEBHOOK_SECRET_DEMO'),
  };
}
