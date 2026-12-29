import request from 'supertest';
import { e2eEnvironment } from './e2e-env';

/** The containers the other e2e files depend on are up and ready. */
describe('Stack health (e2e, Docker stack)', () => {
  const env = e2eEnvironment();

  it('api: GET /health returns status ok', () => {
    return request(env.apiUrl)
      .get('/health')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('api: GET /health/ready reports Postgres and Redis up', () => {
    return request(env.apiUrl)
      .get('/health/ready')
      .expect(200)
      .expect({ status: 'ok', checks: { postgres: 'up', redis: 'up' } });
  });

  it('worker: GET /health on the metrics port answers 200', () => {
    return request(env.workerUrl).get('/health').expect(200);
  });

  it('api: GET /api/config reports demo mode, which the simulator test needs', () => {
    return request(env.apiUrl)
      .get('/api/config')
      .expect(200)
      .expect({ demoMode: true });
  });
});
