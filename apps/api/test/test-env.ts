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
}
