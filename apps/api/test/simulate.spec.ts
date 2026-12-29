import request from 'supertest';
import type { SimulateResponse } from '@eventflow/shared';
import { AppConfig } from '../src/config/app-config.service';
import { simulateDailyKey } from '../src/simulate/simulate.service';
import { createTestApp, demoSecret, resetState, type TestApp } from './helpers';

/**
 * POST /api/simulate against the real AppModule: the endpoint signs a fake
 * lead and calls this app's own POST /webhooks/demo over HTTP. No worker
 * runs, so events stay PENDING.
 */
describe('POST /api/simulate', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await resetState(t);
  });

  afterAll(async () => {
    await t.app.close();
  });

  const simulate = (body: unknown) =>
    request(t.baseUrl)
      .post('/api/simulate')
      .send(body as object);

  it('valid: 202, one new event with a server-made lead, signed with the demo secret', async () => {
    const res = await simulate({ scenario: 'valid' }).expect(202);
    const body = res.body as SimulateResponse;

    expect(body.scenario).toBe('valid');
    expect(body.deliveries).toEqual([
      { status: 202, body: { eventId: body.eventId, status: 'accepted' } },
    ]);
    const row = await t.prisma.event.findUniqueOrThrow({
      where: { id: body.eventId as string },
    });
    expect(row).toMatchObject({
      source: 'demo',
      eventType: 'lead.created',
      status: 'PENDING',
    });
    expect(row.idempotencyKey).toMatch(/^sim_[0-9a-f-]{36}$/);
    expect(row.payload).toEqual({
      id: row.idempotencyKey,
      type: 'lead.created',
      name: expect.any(String),
      email: expect.stringMatching(/^[a-z.]+@[a-z.-]+\.[a-z]+$/),
      company: expect.any(String),
      size: expect.any(Number),
      budget: expect.any(String),
      message: expect.any(String),
    });
    // The secret is used on the server only.
    expect(JSON.stringify(res.body)).not.toContain(demoSecret());
    expect(JSON.stringify(res.headers)).not.toContain(demoSecret());
  });

  it('valid twice: two different idempotency keys, two events', async () => {
    await simulate({ scenario: 'valid' }).expect(202);
    await simulate({ scenario: 'valid' }).expect(202);
    expect(await t.prisma.event.count()).toBe(2);
  });

  it('duplicate: the same signed request twice, 202 then 200, one event', async () => {
    const res = await simulate({ scenario: 'duplicate' }).expect(202);
    const body = res.body as SimulateResponse;

    expect(body.deliveries.map((d) => d.status)).toEqual([202, 200]);
    expect(body.deliveries[0]?.body).toEqual({
      eventId: body.eventId,
      status: 'accepted',
    });
    expect(body.deliveries[1]?.body).toEqual({
      eventId: body.eventId,
      status: 'duplicate',
    });
    expect(await t.prisma.event.count()).toBe(1);
  });

  it('downstream_failure: a valid lead with _simulate set to fail_until_replay', async () => {
    const res = await simulate({ scenario: 'downstream_failure' }).expect(202);
    const row = await t.prisma.event.findUniqueOrThrow({
      where: { id: (res.body as SimulateResponse).eventId as string },
    });
    expect(row.payload).toMatchObject({
      type: 'lead.created',
      _simulate: 'fail_until_replay',
    });
  });

  it.each([
    ['an unknown scenario', { scenario: 'invalid_signature' }],
    ['free text next to the scenario', { scenario: 'valid', name: 'x' }],
    ['a payload from the caller', { scenario: 'valid', payload: { a: 1 } }],
    ['no body', undefined],
  ])('rejects %s with 400 and sends nothing', async (_label, body) => {
    await simulate(body).expect(400);
    expect(await t.prisma.event.count()).toBe(0);
  });

  it('demo mode: the 11th call inside a minute from one IP gets 429 with Retry-After', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push((await simulate({ scenario: 'valid' })).status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(202));
    expect(statuses[10]).toBe(429);
    expect(await t.prisma.event.count()).toBe(10);

    const res = await simulate({ scenario: 'valid' }).expect(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    // One fixed-window counter per IP, as for replay: rl:simulate:{ip}.
    const keys = await t.redis.keys('rl:simulate:*');
    expect(keys).toHaveLength(1);
    expect(await t.redis.get(keys[0] as string)).toBe('12');
  });

  it('demo mode: 429 once SIMULATE_DAILY_CAP calls were made today', async () => {
    const cap = t.app.get(AppConfig).simulateDailyCap;
    await t.redis.set(simulateDailyKey(), String(cap - 1));

    await simulate({ scenario: 'valid' }).expect(202);
    const res = await simulate({ scenario: 'valid' }).expect(429);
    expect(res.body.message).toMatch(/Daily simulate limit/);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(await t.prisma.event.count()).toBe(1);
    expect(await t.redis.ttl(simulateDailyKey())).toBeGreaterThan(86_400);
  });

  it('DEMO_MODE=false: 401 without the admin token, 202 with it, no daily cap', async () => {
    jest.spyOn(AppConfig.prototype, 'demoMode', 'get').mockReturnValue(false);
    const adminToken = t.app.get(AppConfig).adminToken;

    await simulate({ scenario: 'valid' }).expect(401);
    await request(t.baseUrl)
      .post('/api/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ scenario: 'valid' })
      .expect(202);
    expect(await t.redis.exists(simulateDailyKey())).toBe(0);
  });
});
