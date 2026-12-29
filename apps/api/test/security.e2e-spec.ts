import { E2eContext, leadPayload } from './e2e-helpers';

/** Rejected requests at the api container: none of them may store a row. */
describe('Webhook security (e2e, Docker stack)', () => {
  const t = new E2eContext();

  afterAll(() => t.close());

  const unauthorized = {
    message: 'Invalid signature',
    error: 'Unauthorized',
    statusCode: 401,
  };

  it('rejects a bad signature with 401 and stores nothing', async () => {
    const payload = leadPayload();
    const response = await t.postWebhook(JSON.stringify(payload), {
      secret: 'not-the-demo-secret-0123456789',
    });
    expect(response.status).toBe(401);
    expect(response.body).toEqual(unauthorized);
    expect(await t.countRows('demo', payload.id)).toBe(0);
  });

  it('rejects a correctly signed request with a timestamp 301 s old with 401', async () => {
    const payload = leadPayload();
    const response = await t.postWebhook(JSON.stringify(payload), {
      timestamp: Math.floor(Date.now() / 1000) - 301,
    });
    expect(response.status).toBe(401);
    expect(response.body).toEqual(unauthorized);
    expect(await t.countRows('demo', payload.id)).toBe(0);
  });

  it('answers 404 for an unknown source', async () => {
    const payload = leadPayload();
    const response = await t.postWebhook(JSON.stringify(payload), {
      source: 'stripe',
    });
    expect(response.status).toBe(404);
    expect(await t.countRows('stripe', payload.id)).toBe(0);
  });

  it('answers 413 for a signed body over 256 KB', async () => {
    const payload = leadPayload({ message: 'x'.repeat(260 * 1024) });
    const response = await t.postWebhook(JSON.stringify(payload));
    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      statusCode: 413,
      message: 'Payload Too Large',
    });
    expect(await t.countRows('demo', payload.id)).toBe(0);
  });
});
