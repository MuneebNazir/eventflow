import { enrichResultSchema } from '@eventflow/shared';
import { E2eContext, leadPayload } from './e2e-helpers';

/**
 * Happy path, duplicate delivery and concurrent duplicates, through the real
 * api, worker and n8n workflow of the running Docker stack.
 */
describe('Ingestion (e2e, Docker stack)', () => {
  const t = new E2eContext();

  afterEach(() => t.cleanup());
  afterAll(() => t.close());

  it('a signed webhook returns 202 and reaches SUCCEEDED with a valid result within 10 s', async () => {
    const body = JSON.stringify(leadPayload());

    const response = await t.postWebhook(body);
    expect(response.status).toBe(202);
    expect(response.body).toEqual({
      eventId: expect.any(String),
      status: 'accepted',
    });
    const eventId = response.body.eventId as string;
    t.track(eventId);

    const event = await t.waitForStatus(eventId, 'SUCCEEDED', 10_000);
    expect(enrichResultSchema.safeParse(event.result).success).toBe(true);
    expect(event.attemptCount).toBe(1);
    expect(event.latencyMs).toEqual(expect.any(Number));
    expect(event.completedAt).not.toBeNull();
    expect(event.attempts).toHaveLength(1);
    expect(event.attempts[0]).toMatchObject({
      outcome: 'SUCCEEDED',
      httpStatus: 200,
    });
  });

  it('the same request twice returns 202, then 200 with the same event id, and leaves one row', async () => {
    const payload = leadPayload();
    const body = JSON.stringify(payload);

    const first = await t.postWebhook(body);
    t.track(first.body.eventId);
    const second = await t.postWebhook(body);

    expect(first.status).toBe(202);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({
      eventId: first.body.eventId,
      status: 'duplicate',
    });
    expect(await t.countRows('demo', payload.id)).toBe(1);
    await t.waitForStatus(first.body.eventId as string, 'SUCCEEDED', 10_000);
  });

  it('50 identical requests at once produce one row and one processed job', async () => {
    const payload = leadPayload();
    const body = JSON.stringify(payload);
    // One signature and timestamp for all 50: the same delivery, retried by
    // an impatient sender.
    const timestamp = Math.floor(Date.now() / 1000);

    const responses = await Promise.all(
      Array.from({ length: 50 }, () => t.postWebhook(body, { timestamp })),
    );
    const eventIds = new Set(responses.map((r) => r.body.eventId as string));
    for (const id of eventIds) t.track(id);

    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 202)).toHaveLength(1);
    expect(statuses.filter((s) => s === 200)).toHaveLength(49);
    expect(eventIds.size).toBe(1);
    const [eventId] = [...eventIds];
    expect(await t.countRows('demo', payload.id)).toBe(1);

    const event = await t.waitForStatus(eventId, 'SUCCEEDED', 10_000);
    // One job, processed once: one attempt row, one job under the spec's id.
    expect(event.attemptCount).toBe(1);
    expect(event.attempts).toHaveLength(1);
    const job = await t.eventsQueue.getJob(`${eventId}_0`);
    expect(job).toBeDefined();
    expect(await job?.getState()).toBe('completed');
    expect(job?.attemptsMade).toBe(1);
    const { rows } = await t.db.query<{ count: string }>(
      'SELECT count(*) FROM event_attempts WHERE event_id = $1',
      [eventId],
    );
    expect(Number(rows[0].count)).toBe(1);
  });
});
