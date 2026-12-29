import { randomUUID } from 'node:crypto';
import type { SimulateResponse } from '@eventflow/shared';
import { E2eContext, leadPayload } from './e2e-helpers';
import { waitFor } from './wait';

/**
 * A failing downstream (retries, dead letter, replay) and a crash mid-flight
 * (a stored event with no job), against the running Docker stack.
 */
describe('Failure and recovery (e2e, Docker stack)', () => {
  const t = new E2eContext();

  afterEach(() => t.cleanup());
  afterAll(() => t.close());

  it('downstream_failure reaches DEAD after three attempts with a stack trace, and Replay takes it to SUCCEEDED', async () => {
    // The real simulator: it signs a lead with payload._simulate =
    // fail_until_replay and POSTs it to /webhooks/demo. The n8n workflow
    // answers 500 while replayCount is 0 (docs/SPEC.md, n8n contract).
    const simulated = await t
      .api()
      .post('/api/simulate')
      .send({ scenario: 'downstream_failure' });
    expect(simulated.status).toBe(202);
    const { eventId } = simulated.body as SimulateResponse;
    expect(eventId).toEqual(expect.any(String));
    t.track(eventId);
    const id = eventId as string;

    // Three attempts with exponential backoff from BACKOFF_BASE_MS (2 s in
    // .env.example): about 2 s + 4 s of waiting before the last attempt.
    const dead = await t.waitForStatus(id, 'DEAD', 30_000);
    expect(dead.attemptCount).toBe(3);
    expect(dead.attempts).toHaveLength(3);
    for (const attempt of dead.attempts) {
      expect(attempt).toMatchObject({
        replayNo: 0,
        outcome: 'FAILED',
        httpStatus: 500,
      });
      expect(attempt.errorStack).toMatch(/\n\s+at /);
    }
    expect(dead.attempts.map((a) => a.attemptNo)).toEqual([1, 2, 3]);
    expect(dead.deadLetter).toMatchObject({
      reason: 'MAX_ATTEMPTS',
      attemptsMade: 3,
      replayedAt: null,
    });
    expect(dead.deadLetter?.errorStack).toMatch(/\n\s+at /);
    // The processor parks the job on events-dlq right after the DEAD
    // transaction commits, so it can trail the status by a moment.
    await waitFor(() => t.dlq.getJob(`${id}_0`), {
      timeoutMs: 5_000,
      what: 'the events-dlq job',
    });

    const replay = await t.api().post(`/api/events/${id}/replay`);
    expect(replay.status).toBe(202);
    expect(replay.body).toEqual({
      eventId: id,
      status: 'PENDING',
      replayCount: 1,
    });

    const succeeded = await t.waitForStatus(id, 'SUCCEEDED', 10_000);
    expect(succeeded.replayCount).toBe(1);
    expect(succeeded.result).toMatchObject({ scoredBy: expect.any(String) });
    expect(succeeded.deadLetter?.replayedAt).toEqual(expect.any(String));
    // Three failed attempts of the first run, one successful of the replay.
    expect(
      succeeded.attempts.map((a) => [a.replayNo, a.attemptNo, a.outcome]),
    ).toEqual([
      [0, 1, 'FAILED'],
      [0, 2, 'FAILED'],
      [0, 3, 'FAILED'],
      [1, 1, 'SUCCEEDED'],
    ]);
    // Replay removed the parked job from events-dlq.
    expect(await t.dlq.getJob(`${id}_0`)).toBeUndefined();
  });

  it('a PENDING row with no job (crash between insert and enqueue) is processed by the sweeper within 60 s', async () => {
    const id = randomUUID();
    const payload = leadPayload();
    t.track(id);
    // Written straight to Postgres, as if the api crashed after the insert
    // and before the enqueue. received_at is 31 s ago: the row was stored
    // before the crash, and the sweeper only re-adds PENDING events older
    // than 30 s (docs/SPEC.md, WORKER). The 60 s bound covers one full
    // sweeper interval (30 s) plus processing, with room to spare.
    await t.db.query(
      `INSERT INTO events (id, source, idempotency_key, event_type, payload, received_at)
       VALUES ($1, 'demo', $2, 'lead.created', $3::jsonb, now() - interval '31 seconds')`,
      [id, payload.id, JSON.stringify(payload)],
    );
    expect(await t.eventsQueue.getJob(`${id}_0`)).toBeUndefined();

    const event = await t.waitForStatus(id, 'SUCCEEDED', 60_000);
    expect(event.attemptCount).toBe(1);
    expect(event.replayCount).toBe(0);
    // The sweeper re-added it under its existing job id.
    const job = await t.eventsQueue.getJob(`${id}_0`);
    expect(await job?.getState()).toBe('completed');
  }, 75_000);
});
