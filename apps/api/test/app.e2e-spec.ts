import request from 'supertest';
import { createTestApp, type TestApp } from './helpers';

describe('Health (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('GET /health returns status ok', () => {
    return request(t.baseUrl)
      .get('/health')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('GET /health/ready reports Postgres and Redis up', () => {
    return request(t.baseUrl)
      .get('/health/ready')
      .expect(200)
      .expect({ status: 'ok', checks: { postgres: 'up', redis: 'up' } });
  });
});
