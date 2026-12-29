import { envSchema } from './env.schema';

describe('envSchema', () => {
  const valid = {
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    REDIS_URL: 'redis://localhost:6379',
    DEMO_MODE: 'true',
    ADMIN_TOKEN: 'admin-token-0123456789',
    WEBHOOK_SECRET_DEMO: 'demo-secret-0123456789',
    WEBHOOK_SECRET_CRM: 'crm-secret-0123456789',
    N8N_SHARED_SECRET: 'n8n-secret-0123456789',
  };

  it('parses and converts a valid environment, with defaults', () => {
    const env = envSchema.parse({ ...valid, BACKOFF_BASE_MS: '50' });
    expect(env).toMatchObject({
      PORT: 3001,
      DEMO_MODE: true,
      BACKOFF_BASE_MS: 50,
      LOG_LEVEL: 'info',
      N8N_URL: 'http://localhost:5678',
      N8N_TIMEOUT_MS: 10_000,
      WORKER_CONCURRENCY: 5,
      WORKER_METRICS_PORT: 9100,
      WEB_ORIGIN: 'http://localhost:3000',
      STREAM_MAX_CLIENTS: 200,
      SIMULATE_DAILY_CAP: 500,
      EVENT_UPDATES_CHANNEL: 'eventflow:updates',
    });
  });

  it.each([
    ['a missing secret', { WEBHOOK_SECRET_DEMO: undefined }],
    ['a short secret', { WEBHOOK_SECRET_CRM: 'short' }],
    ['a non-boolean DEMO_MODE', { DEMO_MODE: 'yes' }],
    ['a non-numeric BACKOFF_BASE_MS', { BACKOFF_BASE_MS: 'fast' }],
    ['a non-redis REDIS_URL', { REDIS_URL: 'http://localhost:6379' }],
    ['a missing DATABASE_URL', { DATABASE_URL: undefined }],
    ['a missing N8N_SHARED_SECRET', { N8N_SHARED_SECRET: undefined }],
    ['a zero WORKER_CONCURRENCY', { WORKER_CONCURRENCY: '0' }],
    ['a zero STREAM_MAX_CLIENTS', { STREAM_MAX_CLIENTS: '0' }],
    ['a non-numeric SIMULATE_DAILY_CAP', { SIMULATE_DAILY_CAP: 'lots' }],
    ['a WEB_ORIGIN that is not a URL', { WEB_ORIGIN: 'localhost' }],
  ])('rejects %s', (_label, override) => {
    expect(envSchema.safeParse({ ...valid, ...override }).success).toBe(false);
  });
});
