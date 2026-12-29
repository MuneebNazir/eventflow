import { envSchema } from './env.schema';

describe('envSchema', () => {
  const valid = {
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    REDIS_URL: 'redis://localhost:6379',
    DEMO_MODE: 'true',
    ADMIN_TOKEN: 'admin-token-0123456789',
    WEBHOOK_SECRET_DEMO: 'demo-secret-0123456789',
    WEBHOOK_SECRET_CRM: 'crm-secret-0123456789',
  };

  it('parses and converts a valid environment, with defaults', () => {
    const env = envSchema.parse({ ...valid, BACKOFF_BASE_MS: '50' });
    expect(env).toMatchObject({
      PORT: 3001,
      DEMO_MODE: true,
      BACKOFF_BASE_MS: 50,
      LOG_LEVEL: 'info',
    });
  });

  it.each([
    ['a missing secret', { WEBHOOK_SECRET_DEMO: undefined }],
    ['a short secret', { WEBHOOK_SECRET_CRM: 'short' }],
    ['a non-boolean DEMO_MODE', { DEMO_MODE: 'yes' }],
    ['a non-numeric BACKOFF_BASE_MS', { BACKOFF_BASE_MS: 'fast' }],
    ['a non-redis REDIS_URL', { REDIS_URL: 'http://localhost:6379' }],
    ['a missing DATABASE_URL', { DATABASE_URL: undefined }],
  ])('rejects %s', (_label, override) => {
    expect(envSchema.safeParse({ ...valid, ...override }).success).toBe(false);
  });
});
