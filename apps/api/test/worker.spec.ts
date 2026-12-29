import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eventJobId } from '../src/queue/queue.constants';
import {
  createTestApp,
  demoSecret,
  resetState,
  signedHeaders,
  type TestApp,
} from './helpers';
import { N8nStub, VALID_RESULT } from './n8n-stub';
import { TEST_N8N_SHARED_SECRET } from './test-env';
import {
  createTestWorker,
  sleep,
  waitFor,
  type TestWorker,
} from './worker-helpers';

/**
 * The worker against the real Postgres and Redis (test database, test db
 * index), with n8n replaced by a local stub server. BACKOFF_BASE_MS is 50 and
 * N8N_TIMEOUT_MS 1500 (test/test-env.ts). The API app is booted too, so
 * events arrive through POST /webhooks/demo and replays through the real
 * endpoint.
 */
describe('Worker', () => {
  let t: TestApp;
  let w: TestWorker;
  const stub = new N8nStub();

  beforeAll(async () => {
    await stub.start();
    t = await createTestApp();
    w = await createTestWorker();
  });

  beforeEach(async () => {
    stub.reset();
    await resetState(t);
  });

  afterEach(async () => {
    await w.runner.stop();
  });

  afterAll(async () => {
    await w.app.close();
    await t.app.close();
    await stub.stop();
  });

  /** Sends a signed lead through the API and returns its event id. */
  async function ingest(extra: Record<string, unknown> = {}): Promise<string> {
    const body = JSON.stringify({
      id: `lead-${randomUUID()}`,
      type: 'lead.created',
      name: 'Ada Lovelace',
      email: 'ada@acme.io',
      ...extra,
    });
    const res = await request(t.baseUrl)
      .post('/webhooks/demo')
      .set(signedHeaders(demoSecret(), body))
      .send(body)
      .expect(202);
    return res.body.eventId as string;
  }

  const event = (id: string) =>
    t.prisma.event.findUniqueOrThrow({ where: { id } });
  const attempts = (eventId: string) =>
    t.prisma.eventAttempt.findMany({
      where: { eventId },
      orderBy: [{ replayNo: 'asc' }, { attemptNo: 'asc' }],
    });
  const deadLetters = (eventId: string) =>
    t.prisma.deadLetter.findMany({ where: { eventId } });

  async function waitForStatus(
    id: string,
    status: string,
    timeoutMs = 10_000,
  ): Promise<void> {
    await waitFor(async () => (await event(id)).status === status, {
      timeoutMs,
      what: `event ${id} to be ${status}`,
    });
  }

  /** Waits for the events job to leave the queue (completed or failed). */
  async function waitForJobState(
    id: string,
    replayCount: number,
    state: 'completed' | 'failed',
  ): Promise<void> {
    await waitFor(
      async () => {
        const job = await w.eventsQueue.getJob(eventJobId(id, replayCount));
        return (await job?.getState()) === state;
      },
      { what: `job ${eventJobId(id, replayCount)} to be ${state}` },
    );
  }

  it('success: SUCCEEDED with a result, latency_ms and one SUCCEEDED attempt row', async () => {
    await w.runner.start();
    const id = await ingest();

    await waitForStatus(id, 'SUCCEEDED');

    const row = await event(id);
    expect(row.result).toEqual(VALID_RESULT);
    expect(row.latencyMs).toEqual(expect.any(Number));
    expect(row.latencyMs).toBeGreaterThanOrEqual(0);
    expect(row.completedAt).toBeInstanceOf(Date);
    expect(row.attemptCount).toBe(1);
    expect(row.lastError).toBeNull();
    const rows = await attempts(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      replayNo: 0,
      attemptNo: 1,
      outcome: 'SUCCEEDED',
      httpStatus: 200,
      errorMessage: null,
    });
    expect(rows[0]?.durationMs).toBeGreaterThanOrEqual(0);

    // The request followed the contract.
    expect(stub.requests).toHaveLength(1);
    const sent = stub.requests[0];
    expect(sent?.path).toBe('/webhook/eventflow-enrich');
    expect(sent?.headers['x-eventflow-secret']).toBe(TEST_N8N_SHARED_SECRET);
    expect(sent?.body).toEqual({
      eventId: id,
      source: 'demo',
      eventType: 'lead.created',
      payload: expect.objectContaining({ name: 'Ada Lovelace' }),
      attempt: 1,
      replayCount: 0,
    });

    const metrics = await w.metrics.metrics();
    expect(metrics).toMatch(/^eventflow_jobs_total\{outcome="succeeded"\} 1$/m);
  });

  it('500 three times: DEAD, three FAILED attempts, one MAX_ATTEMPTS dead letter with a stack, one job in events-dlq', async () => {
    stub.setDefault({ status: 500, body: { error: 'boom' } });
    await w.runner.start();
    const id = await ingest();

    await waitForStatus(id, 'DEAD');
    await waitForJobState(id, 0, 'failed');

    const row = await event(id);
    expect(row.attemptCount).toBe(3);
    expect(row.lastError).toContain('n8n responded 500');
    const rows = await attempts(id);
    expect(rows.map((a) => [a.attemptNo, a.outcome, a.httpStatus])).toEqual([
      [1, 'FAILED', 500],
      [2, 'FAILED', 500],
      [3, 'FAILED', 500],
    ]);
    for (const attempt of rows) {
      expect(attempt.replayNo).toBe(0);
      expect(attempt.errorMessage).toContain('n8n responded 500');
      expect(attempt.errorStack).toMatch(/^N8nCallError: n8n responded 500/);
      expect(attempt.errorStack).toContain('at ');
    }
    const letters = await deadLetters(id);
    expect(letters).toHaveLength(1);
    expect(letters[0]).toMatchObject({
      reason: 'MAX_ATTEMPTS',
      attemptsMade: 3,
      replayedAt: null,
    });
    expect(letters[0]?.errorMessage).toContain('n8n responded 500');
    expect(letters[0]?.errorStack).toMatch(/N8nCallError[\s\S]*\n\s+at /);
    expect(await w.dlq.getWaitingCount()).toBe(1);
    expect(await w.dlq.getJob(eventJobId(id, 0))).toBeDefined();
    expect(stub.requests.map((r) => r.body.attempt)).toEqual([1, 2, 3]);

    const metrics = await w.metrics.metrics();
    expect(metrics).toMatch(/^eventflow_dead_letters_total 1$/m);
    expect(metrics).toMatch(/^eventflow_jobs_total\{outcome="retried"\} 2$/m);
  });

  it('500 twice, then 200: SUCCEEDED with attempt_count 3', async () => {
    stub.reply({ status: 500 }, { status: 500 });
    await w.runner.start();
    const id = await ingest();

    await waitForStatus(id, 'SUCCEEDED');

    const row = await event(id);
    expect(row.attemptCount).toBe(3);
    expect(row.result).toEqual(VALID_RESULT);
    expect((await attempts(id)).map((a) => a.outcome)).toEqual([
      'FAILED',
      'FAILED',
      'SUCCEEDED',
    ]);
    expect(await deadLetters(id)).toHaveLength(0);
  });

  it('400: DEAD after one attempt, reason UNRECOVERABLE', async () => {
    stub.setDefault({ status: 400, body: { error: 'bad request' } });
    await w.runner.start();
    const id = await ingest();

    await waitForStatus(id, 'DEAD');
    await waitForJobState(id, 0, 'failed');
    await sleep(300); // no further attempt arrives after the backoff

    expect(stub.requests).toHaveLength(1);
    expect((await event(id)).attemptCount).toBe(1);
    const rows = await attempts(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: 'FAILED', httpStatus: 400 });
    const letters = await deadLetters(id);
    expect(letters).toHaveLength(1);
    expect(letters[0]).toMatchObject({
      reason: 'UNRECOVERABLE',
      attemptsMade: 1,
    });
    expect(await w.dlq.getWaitingCount()).toBe(1);
  });

  it('200 with a body that breaks the contract: DEAD, UNRECOVERABLE', async () => {
    stub.setDefault({
      status: 200,
      body: { score: 140, tier: 'lukewarm', summary: 'x', scoredBy: 'rules' },
    });
    await w.runner.start();
    const id = await ingest();

    await waitForStatus(id, 'DEAD');
    await sleep(300);

    expect(stub.requests).toHaveLength(1);
    const letters = await deadLetters(id);
    expect(letters).toHaveLength(1);
    expect(letters[0]?.reason).toBe('UNRECOVERABLE');
    expect(letters[0]?.errorMessage).toContain('breaks the contract');
    expect(letters[0]?.errorMessage).toContain('score');
    expect(letters[0]?.errorMessage).toContain('notified');
    expect((await attempts(id))[0]).toMatchObject({
      outcome: 'FAILED',
      httpStatus: 200,
    });
  });

  it('a stub that hangs past N8N_TIMEOUT_MS is retryable', async () => {
    stub.reply({ hang: true });
    await w.runner.start();
    const id = await ingest();

    await waitForStatus(id, 'SUCCEEDED');

    const rows = await attempts(id);
    expect(rows.map((a) => a.outcome)).toEqual(['FAILED', 'SUCCEEDED']);
    expect(rows[0]?.httpStatus).toBeNull();
    expect(rows[0]?.errorMessage).toBe('n8n did not answer within 1500 ms');
    expect(rows[0]?.durationMs).toBeGreaterThanOrEqual(1400);
    expect((await event(id)).attemptCount).toBe(2);
    expect(await deadLetters(id)).toHaveLength(0);
  });

  it('a job for an event that is already SUCCEEDED changes nothing and does not call n8n', async () => {
    const id = await ingest();
    const completedAt = new Date('2026-01-01T00:00:00Z');
    await t.prisma.event.update({
      where: { id },
      data: {
        status: 'SUCCEEDED',
        result: { kept: true },
        completedAt,
        latencyMs: 42,
      },
    });
    const before = await event(id);

    await w.runner.start();
    await waitForJobState(id, 0, 'completed');

    const job = await w.eventsQueue.getJob(eventJobId(id, 0));
    expect(job?.returnvalue).toEqual({
      outcome: 'skipped',
      reason: 'event already SUCCEEDED',
    });
    expect(stub.requests).toHaveLength(0);
    expect(await event(id)).toEqual(before);
    expect(await attempts(id)).toHaveLength(0);
  });

  describe('replay', () => {
    async function deadEvent(): Promise<string> {
      stub.setDefault({ status: 500 });
      const id = await ingest();
      await waitForStatus(id, 'DEAD');
      await waitForJobState(id, 0, 'failed');
      stub.setDefault({ status: 200, body: VALID_RESULT });
      return id;
    }

    const replay = (id: string) =>
      request(t.baseUrl).post(`/api/events/${id}/replay`);

    it('replays a DEAD event: SUCCEEDED, replay_count 1, replayed_at set, events-dlq empty', async () => {
      await w.runner.start();
      const id = await deadEvent();
      expect(await w.dlq.getWaitingCount()).toBe(1);

      const res = await replay(id).expect(202);
      expect(res.body).toEqual({
        eventId: id,
        status: 'PENDING',
        replayCount: 1,
      });

      await waitForStatus(id, 'SUCCEEDED');
      const row = await event(id);
      expect(row.replayCount).toBe(1);
      expect(row.attemptCount).toBe(1);
      expect(row.result).toEqual(VALID_RESULT);
      const letters = await deadLetters(id);
      expect(letters).toHaveLength(1);
      expect(letters[0]?.replayedAt).toBeInstanceOf(Date);
      expect(await w.dlq.getWaitingCount()).toBe(0);
      expect(await w.dlq.getJob(eventJobId(id, 0))).toBeUndefined();
      const rows = await attempts(id);
      expect(rows.map((a) => [a.replayNo, a.attemptNo, a.outcome])).toEqual([
        [0, 1, 'FAILED'],
        [0, 2, 'FAILED'],
        [0, 3, 'FAILED'],
        [1, 1, 'SUCCEEDED'],
      ]);
      expect(stub.requests.at(-1)?.body).toMatchObject({
        attempt: 1,
        replayCount: 1,
      });
    });

    it('two simultaneous replays give one 202 and one 409', async () => {
      await w.runner.start();
      const id = await deadEvent();

      const [a, b] = await Promise.all([replay(id), replay(id)]);

      expect([a.status, b.status].sort((x, y) => x - y)).toEqual([202, 409]);
      await waitForStatus(id, 'SUCCEEDED');
      expect((await event(id)).replayCount).toBe(1);
      expect(await w.eventsQueue.getJob(eventJobId(id, 2))).toBeUndefined();
    });

    it('returns 409 for an event that is not DEAD, and 404 for an unknown one', async () => {
      const id = await ingest(); // PENDING, no worker running
      const res = await replay(id).expect(409);
      expect(res.body.message).toBe('Only a DEAD event can be replayed');
      expect((await event(id)).replayCount).toBe(0);

      await replay(randomUUID()).expect(404);
    });

    it('limits replay to 10 requests per minute per IP in demo mode', async () => {
      const id = await ingest();
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) statuses.push((await replay(id)).status);
      expect(statuses.slice(0, 10).every((s) => s === 409)).toBe(true);
      expect(statuses[10]).toBe(429);
    });
  });

  it('sweeper: a PENDING row with no job is processed within one sweep', async () => {
    const id = randomUUID();
    await t.prisma.event.create({
      data: {
        id,
        source: 'demo',
        idempotencyKey: `orphan-${id}`,
        eventType: 'lead.created',
        payload: { name: 'Orphan Lead', email: 'orphan@acme.io' },
        receivedAt: new Date(Date.now() - 60_000),
      },
    });
    expect(await w.eventsQueue.getJob(eventJobId(id, 0))).toBeUndefined();

    await w.runner.start();
    // One scheduler tick, delivered through the maintenance worker.
    const tick = await w.maintenanceQueue.add('sweep-pending', {});

    await waitForStatus(id, 'SUCCEEDED');
    const job = await w.eventsQueue.getJob(eventJobId(id, 0));
    expect(job?.data).toEqual({ eventId: id, replayCount: 0 });
    await waitFor(async () => (await tick.getState()) === 'completed');
  });

  it('sweeper: a fresh PENDING event is left alone', async () => {
    const id = await ingest();
    await w.eventsQueue.remove(eventJobId(id, 0));
    expect(await w.maintenance.sweep()).toBe(0);
    expect(await w.eventsQueue.getJob(eventJobId(id, 0))).toBeUndefined();
  });

  it('two workers create one sweeper scheduler', async () => {
    const second = await createTestWorker();
    try {
      await Promise.all([w.runner.start(), second.runner.start()]);
      const schedulers = await w.maintenanceQueue.getJobSchedulers();
      const ids = schedulers.map((s) => s.key).sort();
      expect(ids).toEqual(['demo-cleanup', 'sweep-pending']);
      const sweeper = schedulers.find((s) => s.key === 'sweep-pending');
      expect(sweeper?.every).toBe(30_000);
    } finally {
      await second.runner.stop();
      await second.app.close();
    }
  });

  it('shutdown: stopping the worker during a slow job lets that job finish', async () => {
    stub.setDefault({ status: 200, body: VALID_RESULT, delayMs: 1000 });
    await w.runner.start();
    const id = await ingest();
    await waitFor(async () => stub.requests.length === 1, {
      what: 'the job to reach n8n',
    });
    expect((await event(id)).status).toBe('PROCESSING');

    const stopStarted = Date.now();
    await w.runner.stop();
    const stopTook = Date.now() - stopStarted;

    // stop() returned only after the job finished.
    expect(stopTook).toBeGreaterThanOrEqual(500);
    const row = await event(id);
    expect(row.status).toBe('SUCCEEDED');
    expect(await attempts(id)).toHaveLength(1);
    const job = await w.eventsQueue.getJob(eventJobId(id, 0));
    expect(await job?.getState()).toBe('completed');
  });
});
