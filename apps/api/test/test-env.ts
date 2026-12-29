import { config } from 'dotenv';

/**
 * Points the process at the test database and the test Redis db index, read
 * from TEST_DATABASE_URL and TEST_REDIS_URL in the root .env (or the
 * environment, in CI). Refuses to run against anything that does not look
 * like a test target, because the suite truncates tables and flushes Redis.
 */
export function useTestEnvironment(): void {
  config({ path: ['../../.env', '.env'], quiet: true });

  const databaseUrl = process.env.TEST_DATABASE_URL;
  const redisUrl = process.env.TEST_REDIS_URL;
  if (!databaseUrl || !redisUrl) {
    throw new Error(
      'TEST_DATABASE_URL and TEST_REDIS_URL must be set (see .env.example)',
    );
  }
  const databaseName = new URL(databaseUrl).pathname.slice(1);
  if (!databaseName.endsWith('_test')) {
    throw new Error(
      `TEST_DATABASE_URL must name a database ending in _test, got "${databaseName}"`,
    );
  }
  const redisDb = Number(new URL(redisUrl).pathname.slice(1) || '0');
  if (!Number.isInteger(redisDb) || redisDb === 0) {
    throw new Error('TEST_REDIS_URL must select a Redis db index other than 0');
  }

  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = databaseUrl;
  process.env.REDIS_URL = redisUrl;
  process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? 'silent';
  // Worker tests: short retries, and n8n replaced by the stub server in
  // test/n8n-stub.ts on a fixed local port.
  process.env.BACKOFF_BASE_MS = '50';
  process.env.N8N_URL = `http://127.0.0.1:${testN8nStubPort()}`;
  process.env.N8N_TIMEOUT_MS = '1500';
  process.env.N8N_SHARED_SECRET = TEST_N8N_SHARED_SECRET;
  // Redis pub/sub ignores the db index: on the default channel, test events
  // would reach a dashboard streaming from the compose stack. Always set,
  // whatever the environment says.
  process.env.EVENT_UPDATES_CHANNEL = TEST_EVENT_UPDATES_CHANNEL;
  process.env.WEB_ORIGIN = TEST_WEB_ORIGIN;
}

/** Updates channel of the test suite; never the stack's eventflow:updates. */
export const TEST_EVENT_UPDATES_CHANNEL = 'eventflow:test:updates';

/** CORS origin during tests. */
export const TEST_WEB_ORIGIN = 'http://web.test';

/** Shared secret the worker sends to the stub during tests. */
export const TEST_N8N_SHARED_SECRET = 'test-n8n-shared-secret-0123456789';

/** Port of the n8n stub (TEST_N8N_STUB_PORT, default 5699). */
export function testN8nStubPort(): number {
  return Number(process.env.TEST_N8N_STUB_PORT ?? 5699);
}
