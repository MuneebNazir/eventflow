import { createHash } from 'node:crypto';
import request from 'supertest';
import { EventsQueueProducer } from '../src/queue/events-queue.producer';
import { eventJobId } from '../src/queue/queue.constants';
import { EventStore } from '../src/webhooks/event-store';
import {
  createTestApp,
  demoSecret,
  resetState,
  signedHeaders,
  type TestApp,
} from './helpers';

/**
 * POST /webhooks/:source against the real AppModule, the compose Postgres
 * (test database) and Redis (test db index). No queue processor exists, so
 * every enqueued job stays in `waiting`.
 */
describe('POST /webhooks/:source', () => {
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

  function lead(extra: Record<string, unknown> = {}): string {
    return JSON.stringify({
      type: 'lead.created',
      name: 'Ada Lovelace',
      email: 'ada@acme.io',
      company: 'Acme Analytics',
      ...extra,
    });
  }

  function post(
    body: string,
    headers: Record<string, string>,
    source = 'demo',
  ): request.Test {
    return request(t.baseUrl)
      .post(`/webhooks/${source}`)
      .set(headers)
      .send(body);
  }

  const countEvents = () => t.prisma.event.count();
  const countWaitingJobs = () => t.eventsQueue.getWaitingCount();

  it('accepts a validly signed webhook: 202, one PENDING row, one waiting job', async () => {
    const body = lead({ id: 'lead-1' });
    const res = await post(body, signedHeaders(demoSecret(), body)).expect(202);

    expect(res.body).toEqual({
      eventId: expect.any(String),
      status: 'accepted',
    });
    const eventId = res.body.eventId as string;

    const rows = await t.prisma.event.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: eventId,
      source: 'demo',
      idempotencyKey: 'lead-1',
      eventType: 'lead.created',
      status: 'PENDING',
      attemptCount: 0,
      replayCount: 0,
    });
    expect(rows[0]?.payload).toEqual(JSON.parse(body));

    expect(await countWaitingJobs()).toBe(1);
    const job = await t.eventsQueue.getJob(eventJobId(eventId, 0));
    expect(job?.data).toEqual({ eventId, replayCount: 0 });
    expect(job?.opts).toMatchObject({
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: Number(process.env.BACKOFF_BASE_MS ?? 2000),
      },
    });
    expect(await t.redis.get('idem:demo:lead-1')).toBe(eventId);
    expect(await t.redis.ttl('idem:demo:lead-1')).toBeGreaterThan(86_000);
  });

  it('rejects a wrong signature with 401 and writes nothing', async () => {
    const body = lead();
    const res = await post(
      body,
      signedHeaders('not-the-demo-secret', body),
    ).expect(401);

    expect(res.body).toEqual({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Invalid signature',
    });
    expect(await countEvents()).toBe(0);
    expect(await countWaitingJobs()).toBe(0);
  });

  it('rejects a timestamp 10 minutes old with 401, same body, and writes nothing', async () => {
    const body = lead();
    const tenMinutesAgo = Math.floor(Date.now() / 1000) - 600;
    const res = await post(
      body,
      signedHeaders(demoSecret(), body, { timestamp: tenMinutesAgo }),
    ).expect(401);

    expect(res.body).toEqual({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Invalid signature',
    });
    expect(await countEvents()).toBe(0);
    expect(await countWaitingJobs()).toBe(0);
  });

  it('returns 404 for an unknown source', async () => {
    const body = lead();
    await post(body, signedHeaders(demoSecret(), body), 'stripe').expect(404);
    expect(await countEvents()).toBe(0);
  });

  it('returns 400 for malformed JSON', async () => {
    const body = '{"type": "lead.created", "name": ';
    await post(body, signedHeaders(demoSecret(), body)).expect(400);
    expect(await countEvents()).toBe(0);
    expect(await countWaitingJobs()).toBe(0);
  });

  it('returns 413 for a body over 256 KB', async () => {
    const body = lead({ notes: 'x'.repeat(256 * 1024) });
    await post(body, signedHeaders(demoSecret(), body)).expect(413);
    expect(await countEvents()).toBe(0);
  });

  it('answers the same idempotency key 202 then 200 with the same eventId, one row, one job', async () => {
    const first = lead({ attempt: 1 });
    const second = lead({ attempt: 2 });
    const res1 = await post(
      first,
      signedHeaders(demoSecret(), first, { idempotencyKey: 'order-77' }),
    ).expect(202);
    const res2 = await post(
      second,
      signedHeaders(demoSecret(), second, { idempotencyKey: 'order-77' }),
    ).expect(200);

    expect(res1.body.status).toBe('accepted');
    expect(res2.body).toEqual({
      eventId: res1.body.eventId,
      status: 'duplicate',
    });
    expect(await countEvents()).toBe(1);
    expect(await countWaitingJobs()).toBe(1);
  });

  it('gives exactly one 202 and nineteen 200s for 20 identical concurrent requests', async () => {
    const body = lead({ id: 'burst-1' });
    const headers = signedHeaders(demoSecret(), body, {
      idempotencyKey: 'burst-1',
    });

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => post(body, headers)),
    );

    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 202)).toHaveLength(1);
    expect(statuses.filter((s) => s === 200)).toHaveLength(19);
    const eventIds = new Set(responses.map((r) => r.body.eventId as string));
    expect(eventIds.size).toBe(1);
    expect(await countEvents()).toBe(1);
    expect(await countWaitingJobs()).toBe(1);
  });

  it('still answers 200 duplicate when the Redis key was lost between two requests', async () => {
    const body = lead({ id: 'lost-key-1' });
    const res1 = await post(body, signedHeaders(demoSecret(), body)).expect(
      202,
    );
    await t.redis.del('idem:demo:lost-key-1');

    const res2 = await post(body, signedHeaders(demoSecret(), body)).expect(
      200,
    );

    expect(res2.body).toEqual({
      eventId: res1.body.eventId,
      status: 'duplicate',
    });
    expect(await countEvents()).toBe(1);
    expect(await countWaitingJobs()).toBe(1);
    // The key is restored with the stored event id.
    expect(await t.redis.get('idem:demo:lost-key-1')).toBe(res1.body.eventId);
  });

  it('returns 500 and deletes the Redis key when the Postgres insert throws', async () => {
    jest
      .spyOn(t.app.get(EventStore), 'insertIfAbsent')
      .mockRejectedValueOnce(new Error('simulated insert failure'));
    const body = lead({ id: 'insert-fails-1' });

    await post(body, signedHeaders(demoSecret(), body)).expect(500);

    expect(await t.redis.exists('idem:demo:insert-fails-1')).toBe(0);
    expect(await countEvents()).toBe(0);
    expect(await countWaitingJobs()).toBe(0);

    // The sender's retry is then accepted as a new event.
    await post(body, signedHeaders(demoSecret(), body)).expect(202);
  });

  it('returns 202 and keeps the row PENDING when enqueue throws', async () => {
    jest
      .spyOn(t.app.get(EventsQueueProducer), 'enqueue')
      .mockRejectedValueOnce(new Error('simulated enqueue failure'));
    const body = lead({ id: 'enqueue-fails-1' });

    const res = await post(body, signedHeaders(demoSecret(), body)).expect(202);

    expect(res.body.status).toBe('accepted');
    const row = await t.prisma.event.findUnique({
      where: { id: res.body.eventId },
    });
    expect(row?.status).toBe('PENDING');
    expect(await countWaitingJobs()).toBe(0);
  });

  it('uses payload.id as the key when there is no X-Idempotency-Key', async () => {
    const body = lead({ id: 'payload-id-9' });
    const res = await post(body, signedHeaders(demoSecret(), body)).expect(202);

    const row = await t.prisma.event.findUnique({
      where: { id: res.body.eventId },
    });
    expect(row?.idempotencyKey).toBe('payload-id-9');
    expect(await t.redis.get('idem:demo:payload-id-9')).toBe(res.body.eventId);
  });

  it('uses the sha256 of the raw body when there is neither header nor payload.id', async () => {
    const body = lead({ note: 'no id here' });
    const res = await post(body, signedHeaders(demoSecret(), body)).expect(202);

    const bodyHash = createHash('sha256').update(body).digest('hex');
    const row = await t.prisma.event.findUnique({
      where: { id: res.body.eventId },
    });
    expect(row?.idempotencyKey).toBe(bodyHash);

    // The same bytes again are a duplicate.
    const again = await post(body, signedHeaders(demoSecret(), body)).expect(
      200,
    );
    expect(again.body.eventId).toBe(res.body.eventId);
  });

  it('counts accepted, duplicate and rejected requests in /metrics', async () => {
    const body = lead({ id: 'metrics-1' });
    await post(body, signedHeaders(demoSecret(), body)).expect(202);
    await post(body, signedHeaders(demoSecret(), body)).expect(200);
    await post(body, signedHeaders('wrong-secret-value', body)).expect(401);

    const res = await request(t.baseUrl).get('/metrics').expect(200);
    const line = (outcome: string) =>
      new RegExp(
        `^eventflow_webhooks_received_total\\{source="demo",outcome="${outcome}"\\} (\\d+)$`,
        'm',
      ).exec(res.text)?.[1];
    expect(Number(line('accepted'))).toBeGreaterThanOrEqual(1);
    expect(Number(line('duplicate'))).toBeGreaterThanOrEqual(1);
    expect(Number(line('rejected'))).toBeGreaterThanOrEqual(1);
    expect(res.text).toMatch(/^eventflow_ingest_duration_seconds_bucket\{/m);
  });
});
