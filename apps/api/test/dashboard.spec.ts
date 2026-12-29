import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type {
  EventDetail,
  EventListItem,
  EventListResponse,
  EventStatus,
  StatsResponse,
} from '@eventflow/shared';
import { encodeCursor } from '../src/events/events-query.service';
import { createTestApp, resetState, type TestApp } from './helpers';
import { TEST_WEB_ORIGIN } from './test-env';

/**
 * Read endpoints of the dashboard: GET /api/stats, GET /api/events,
 * GET /api/events/:id and GET /api/config. Rows are inserted directly so
 * statuses, timestamps and latencies are exact.
 */
describe('Dashboard read API', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    await resetState(t);
  });

  afterAll(async () => {
    await t.app.close();
  });

  const HOUR = 3_600_000;

  interface Seed {
    status?: EventStatus;
    source?: string;
    idempotencyKey?: string;
    /** Postgres timestamptz literal, microseconds allowed. */
    receivedAt?: string;
    latencyMs?: number | null;
    payload?: unknown;
  }

  /** Inserts one event row with raw SQL (keeps microsecond timestamps). */
  async function seed(row: Seed = {}): Promise<string> {
    const id = randomUUID();
    await t.prisma.$executeRawUnsafe(
      `INSERT INTO events (id, source, idempotency_key, event_type, payload,
                           status, latency_ms, received_at)
       VALUES ($1::uuid, $2, $3, 'lead.created', $4::jsonb, $5::event_status,
               $6, $7::timestamptz)`,
      id,
      row.source ?? 'demo',
      row.idempotencyKey ?? `key-${id}`,
      JSON.stringify(row.payload ?? { name: 'Ada' }),
      row.status ?? 'PENDING',
      row.latencyMs ?? null,
      row.receivedAt ?? new Date().toISOString(),
    );
    return id;
  }

  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

  describe('GET /api/stats', () => {
    it('zero events: counts 0 and successRate and p95 null, not NaN', async () => {
      const res = await request(t.baseUrl).get('/api/stats').expect(200);
      expect(res.body).toEqual<StatsResponse>({
        total: 0,
        succeeded: 0,
        dead: 0,
        successRate: null,
        queue: { waiting: 0, active: 0, delayed: 0 },
        dlqCount: 0,
        p95LatencyMs: null,
      });
    });

    it('success rate is succeeded / (succeeded + dead) inside the window; dlqCount counts every DEAD event', async () => {
      for (const latencyMs of [100, 200, 300]) {
        await seed({ status: 'SUCCEEDED', latencyMs, receivedAt: ago(HOUR) });
      }
      await seed({ status: 'DEAD', receivedAt: ago(2 * HOUR) });
      await seed({ status: 'PENDING' });
      await seed({ status: 'RETRYING' });
      // Outside the 24 h window.
      await seed({
        status: 'SUCCEEDED',
        latencyMs: 9_999,
        receivedAt: ago(30 * HOUR),
      });
      await seed({ status: 'DEAD', receivedAt: ago(30 * HOUR) });
      await t.eventsQueue.add('process-event', {
        eventId: 'x',
        replayCount: 0,
      });

      const res = await request(t.baseUrl)
        .get('/api/stats?window=24h')
        .expect(200);
      expect(res.body).toEqual<StatsResponse>({
        total: 6,
        succeeded: 3,
        dead: 1,
        successRate: 0.75,
        queue: { waiting: 1, active: 0, delayed: 0 },
        dlqCount: 2,
        // Nearest rank: the 95th percentile of 100, 200, 300 is 300.
        p95LatencyMs: 300,
      });

      const week = await request(t.baseUrl).get('/api/stats?window=7d');
      expect(week.body).toMatchObject({ total: 8, succeeded: 4, dead: 2 });
      expect(week.body.successRate).toBeCloseTo(4 / 6);

      const hour = await request(t.baseUrl).get('/api/stats?window=1h');
      expect(hour.body).toMatchObject({ total: 2, succeeded: 0, dead: 0 });
      expect(hour.body.successRate).toBeNull();
    });

    it('rejects an unknown window with 400', async () => {
      await request(t.baseUrl).get('/api/stats?window=forever').expect(400);
    });
  });

  describe('GET /api/events', () => {
    const list = async (query = '') =>
      (await request(t.baseUrl).get(`/api/events${query}`).expect(200))
        .body as EventListResponse;

    it('returns newest first with a 200-character payload preview', async () => {
      const older = await seed({ receivedAt: ago(2_000) });
      const newer = await seed({
        receivedAt: ago(1_000),
        payload: { message: 'x'.repeat(1_000) },
      });
      const page = await list();
      expect(page.items.map((item) => item.id)).toEqual([newer, older]);
      expect(page.nextCursor).toBeNull();

      const item = page.items[0] as EventListItem;
      expect(item.payloadPreview).toHaveLength(200);
      expect(item.payloadPreview).toBe(
        `{"message": "${'x'.repeat(200 - '{"message": "'.length)}`,
      );
      expect(item).not.toHaveProperty('payload');
      expect(Object.keys(item).sort()).toEqual(
        [
          'attemptCount',
          'completedAt',
          'eventType',
          'id',
          'idempotencyKey',
          'lastError',
          'latencyMs',
          'payloadPreview',
          'receivedAt',
          'replayCount',
          'source',
          'status',
        ].sort(),
      );
    });

    it('pages with the cursor without skipping or repeating rows, down to the microsecond', async () => {
      const ids: string[] = [];
      // Rows one microsecond apart, and two with the same timestamp (the id
      // breaks the tie). A cursor holding milliseconds would lose rows here.
      for (const micros of ['000001', '000002', '000003', '000003', '000004']) {
        ids.push(await seed({ receivedAt: `2026-12-29T10:00:00.${micros}Z` }));
      }
      const expected = (
        await t.prisma.$queryRawUnsafe<{ id: string }[]>(
          'SELECT id FROM events ORDER BY received_at DESC, id DESC',
        )
      ).map((row) => row.id);

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const query: string = cursor
          ? `?limit=2&cursor=${encodeURIComponent(cursor)}`
          : '?limit=2';
        const page = await list(query);
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor);

      expect(pages).toBe(3);
      expect(seen).toEqual(expected);
      expect(new Set(seen).size).toBe(ids.length);
    });

    it('filters by status and source, and combines filters', async () => {
      const deadDemo = await seed({ status: 'DEAD', source: 'demo' });
      const deadCrm = await seed({ status: 'DEAD', source: 'crm' });
      await seed({ status: 'SUCCEEDED', source: 'crm' });

      const dead = await list('?status=DEAD');
      expect(dead.items.map((i) => i.id).sort()).toEqual(
        [deadDemo, deadCrm].sort(),
      );
      const crm = await list('?source=crm');
      expect(crm.items).toHaveLength(2);
      expect(crm.items.every((i) => i.source === 'crm')).toBe(true);
      const both = await list('?status=DEAD&source=crm');
      expect(both.items.map((i) => i.id)).toEqual([deadCrm]);
      // Empty values mean "no filter", as the dashboard sends them.
      expect((await list('?status=&source=&q=')).items).toHaveLength(3);
    });

    it('q matches the start of the event id or part of the idempotency key, literally', async () => {
      const byKey = await seed({ idempotencyKey: 'order-2026-0042' });
      const withPercent = await seed({ idempotencyKey: '100%_off' });
      await seed({ idempotencyKey: '100 off' });

      expect((await list('?q=2026-00')).items.map((i) => i.id)).toEqual([
        byKey,
      ]);
      expect(
        (await list(`?q=${byKey.slice(0, 8).toUpperCase()}`)).items.map(
          (i) => i.id,
        ),
      ).toEqual([byKey]);
      expect((await list(`?q=${byKey}`)).items.map((i) => i.id)).toEqual([
        byKey,
      ]);
      // % and _ are not wildcards.
      expect(
        (await list(`?q=${encodeURIComponent('0%_')}`)).items.map((i) => i.id),
      ).toEqual([withPercent]);
      expect((await list('?q=nothing-matches')).items).toEqual([]);
    });

    it.each([
      ['an unknown status', '?status=LOST'],
      ['an unknown source', '?source=stripe'],
      ['a limit of 0', '?limit=0'],
      ['a limit above 100', '?limit=101'],
      ['a cursor it did not issue', '?cursor=bm90LWEtY3Vyc29y'],
      [
        'a cursor with a millisecond timestamp',
        `?cursor=${encodeCursor({ receivedAt: '2026-12-29T10:00:00.000Z', id: randomUUID() })}`,
      ],
    ])('rejects %s with 400', async (_label, query) => {
      await request(t.baseUrl).get(`/api/events${query}`).expect(400);
    });
  });

  describe('GET /api/events/:id', () => {
    it('returns the full payload and result, attempts oldest first, and the latest dead letter', async () => {
      const payload = { message: 'y'.repeat(500), nested: { a: [1, 2] } };
      const id = await seed({ status: 'SUCCEEDED', payload, latencyMs: 42 });
      const result = {
        score: 85,
        tier: 'hot',
        summary: 'ok',
        scoredBy: 'rules',
        notified: false,
      };
      await t.prisma.event.update({
        where: { id },
        data: { result, replayCount: 1, attemptCount: 1 },
      });
      const started = new Date('2026-12-29T10:00:00.000Z');
      await t.prisma.eventAttempt.createMany({
        data: [
          {
            eventId: id,
            replayNo: 1,
            attemptNo: 1,
            outcome: 'SUCCEEDED',
            httpStatus: 200,
            durationMs: 5,
            startedAt: started,
          },
          {
            eventId: id,
            replayNo: 0,
            attemptNo: 2,
            outcome: 'FAILED',
            httpStatus: 500,
            errorMessage: 'n8n answered 500',
            errorStack: 'Error: n8n answered 500\n    at x',
            durationMs: 7,
            startedAt: started,
          },
          {
            eventId: id,
            replayNo: 0,
            attemptNo: 1,
            outcome: 'FAILED',
            httpStatus: 500,
            errorMessage: 'n8n answered 500',
            errorStack: 'Error: n8n answered 500\n    at y',
            durationMs: 6,
            startedAt: started,
          },
        ],
      });
      await t.prisma.deadLetter.create({
        data: {
          eventId: id,
          reason: 'MAX_ATTEMPTS',
          errorMessage: 'n8n answered 500',
          errorStack: 'Error: n8n answered 500',
          attemptsMade: 2,
          replayedAt: new Date(),
        },
      });

      const res = await request(t.baseUrl).get(`/api/events/${id}`).expect(200);
      const detail = res.body as EventDetail;
      expect(detail).toMatchObject({
        id,
        status: 'SUCCEEDED',
        payload,
        result,
        replayCount: 1,
        latencyMs: 42,
      });
      expect(
        detail.attempts.map((a) => [a.replayNo, a.attemptNo, a.outcome]),
      ).toEqual([
        [0, 1, 'FAILED'],
        [0, 2, 'FAILED'],
        [1, 1, 'SUCCEEDED'],
      ]);
      expect(detail.attempts[0]).toMatchObject({
        id: expect.any(String),
        httpStatus: 500,
        errorMessage: 'n8n answered 500',
        errorStack: expect.stringContaining('at y'),
        durationMs: 6,
        startedAt: started.toISOString(),
      });
      expect(detail.deadLetter).toMatchObject({
        reason: 'MAX_ATTEMPTS',
        attemptsMade: 2,
        errorMessage: 'n8n answered 500',
        replayedAt: expect.any(String),
      });
    });

    it('an event that never died has no dead letter and no attempts yet', async () => {
      const id = await seed();
      const res = await request(t.baseUrl).get(`/api/events/${id}`).expect(200);
      expect(res.body).toMatchObject({
        attempts: [],
        deadLetter: null,
        result: null,
      });
    });

    it('404 for an unknown id, 400 for a malformed one', async () => {
      await request(t.baseUrl).get(`/api/events/${randomUUID()}`).expect(404);
      await request(t.baseUrl).get('/api/events/not-a-uuid').expect(400);
    });
  });

  describe('GET /api/config and CORS', () => {
    it('returns demoMode and nothing else', async () => {
      const res = await request(t.baseUrl).get('/api/config').expect(200);
      expect(res.body).toEqual({ demoMode: true });
    });

    it('allows WEB_ORIGIN, including the preflight of a POST, and no other origin', async () => {
      const preflight = await request(t.baseUrl)
        .options('/api/simulate')
        .set('Origin', TEST_WEB_ORIGIN)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type')
        .expect(204);
      expect(preflight.headers['access-control-allow-origin']).toBe(
        TEST_WEB_ORIGIN,
      );
      expect(preflight.headers['access-control-allow-methods']).toContain(
        'POST',
      );

      const read = await request(t.baseUrl)
        .get('/api/stats')
        .set('Origin', TEST_WEB_ORIGIN)
        .expect(200);
      expect(read.headers['access-control-allow-origin']).toBe(TEST_WEB_ORIGIN);

      const other = await request(t.baseUrl)
        .get('/api/stats')
        .set('Origin', 'http://evil.example');
      expect(other.headers['access-control-allow-origin']).not.toBe(
        'http://evil.example',
      );
    });
  });
});
