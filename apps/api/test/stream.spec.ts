import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import request from 'supertest';
import {
  EVENT_UPDATES_CHANNEL,
  type EventListItem,
  type EventListResponse,
  type StatsResponse,
} from '@eventflow/shared';
import { AppConfig } from '../src/config/app-config.service';
import { StreamHub } from '../src/stream/stream.hub';
import {
  createTestApp,
  demoSecret,
  resetState,
  signedHeaders,
  type TestApp,
} from './helpers';
import { N8nStub } from './n8n-stub';
import { openStream, type SseConnection } from './sse-client';
import { TEST_EVENT_UPDATES_CHANNEL, TEST_WEB_ORIGIN } from './test-env';
import {
  createTestWorker,
  sleep,
  waitFor,
  type TestWorker,
} from './worker-helpers';

/**
 * GET /api/stream against the real AppModule and WorkerModule, with n8n
 * replaced by the stub. Events arrive through POST /webhooks/demo.
 */
describe('GET /api/stream', () => {
  let t: TestApp;
  let w: TestWorker;
  let hub: StreamHub;
  const stub = new N8nStub();
  const open: SseConnection[] = [];

  async function connect(headers: Record<string, string> = {}) {
    const connection = await openStream(t.baseUrl, headers);
    open.push(connection);
    return connection;
  }

  beforeAll(async () => {
    await stub.start();
    t = await createTestApp();
    w = await createTestWorker();
    hub = t.app.get(StreamHub);
  });

  beforeEach(async () => {
    stub.reset();
    await resetState(t);
  });

  afterEach(async () => {
    for (const connection of open.splice(0)) connection.close();
    await waitFor(async () => hub.clientCount === 0, {
      what: 'every stream client to be released',
    });
    await w.runner.stop();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await w.app.close();
    await t.app.close();
    await stub.stop();
  });

  async function ingest(): Promise<string> {
    const body = JSON.stringify({
      id: `lead-${randomUUID()}`,
      type: 'lead.created',
      name: 'Ada Lovelace',
      email: 'ada@acme.io',
    });
    const res = await request(t.baseUrl)
      .post('/webhooks/demo')
      .set(signedHeaders(demoSecret(), body))
      .send(body)
      .expect(202);
    return res.body.eventId as string;
  }

  it('sends SSE headers, an event message after ingest, another when the event succeeds, and stats', async () => {
    const stream = await connect({ Origin: TEST_WEB_ORIGIN });
    expect(stream.status).toBe(200);
    expect(stream.headers['content-type']).toMatch(/^text\/event-stream/);
    expect(stream.headers['x-accel-buffering']).toBe('no');
    expect(stream.headers['cache-control']).toMatch(/no-cache/);
    expect(stream.headers['access-control-allow-origin']).toBe(TEST_WEB_ORIGIN);
    await waitFor(async () => hub.clientCount === 1, { what: 'one client' });

    const id = await ingest();
    const pending = await stream.waitForMessage<EventListItem>(
      'event',
      (item) => item.id === id && item.status === 'PENDING',
    );
    expect(pending).toMatchObject({
      id,
      source: 'demo',
      eventType: 'lead.created',
      attemptCount: 0,
      replayCount: 0,
      latencyMs: null,
    });

    await w.runner.start();
    const succeeded = await stream.waitForMessage<EventListItem>(
      'event',
      (item) => item.id === id && item.status === 'SUCCEEDED',
    );
    expect(succeeded.attemptCount).toBe(1);
    expect(succeeded.latencyMs).toEqual(expect.any(Number));
    expect(succeeded.completedAt).toEqual(expect.any(String));

    // The message is the row in list shape: the same as GET /api/events.
    const list = await request(t.baseUrl).get('/api/events').expect(200);
    const [row] = (list.body as EventListResponse).items;
    expect(succeeded).toEqual(row);

    const stats = await stream.waitForMessage<StatsResponse>(
      'stats',
      (s) => s.succeeded === 1,
    );
    expect(stats).toMatchObject({ total: 1, succeeded: 1, dead: 0 });
    expect(stats.successRate).toBe(1);
  });

  it('recomputes stats at most once per second', async () => {
    const stream = await connect();
    await waitFor(async () => hub.clientCount === 1, { what: 'one client' });
    const started = Date.now();
    for (let i = 0; i < 5; i += 1) await ingest();
    await stream.waitForMessage<StatsResponse>('stats', (s) => s.total === 5);
    const elapsed = Date.now() - started;
    // Five changes in a burst: one stats message at once, then at most one
    // per elapsed second.
    expect(stream.messages('stats').length).toBeLessThanOrEqual(
      1 + Math.ceil(elapsed / 1000),
    );
    expect(stream.messages('event')).toHaveLength(5);
  });

  it('releases the client and its resources when the client disconnects', async () => {
    const listenersBefore = hub.subscriberListenerCount;
    const first = await connect();
    const second = await connect();
    await waitFor(async () => hub.clientCount === 2, { what: 'two clients' });

    first.close();
    await waitFor(async () => hub.clientCount === 1, {
      what: 'the first client to be released',
    });

    // The remaining client still gets messages; the closed one is not written to.
    const id = await ingest();
    await second.waitForMessage<EventListItem>('event', (e) => e.id === id);
    expect(first.messages('event')).toHaveLength(0);

    second.close();
    await waitFor(async () => hub.clientCount === 0, {
      what: 'the second client to be released',
    });
    // Still one Redis subscriber with one listener, whatever the clients did.
    expect(hub.subscriberListenerCount).toBe(listenersBefore);
    expect(listenersBefore).toBe(1);
  });

  it('answers 503 above STREAM_MAX_CLIENTS and frees the slot on disconnect', async () => {
    jest
      .spyOn(AppConfig.prototype, 'streamMaxClients', 'get')
      .mockReturnValue(1);
    const first = await connect();
    await waitFor(async () => hub.clientCount === 1, { what: 'one client' });

    const refused = await connect();
    expect(refused.status).toBe(503);
    await refused.ended;
    expect(JSON.parse(refused.body())).toMatchObject({ statusCode: 503 });
    expect(hub.clientCount).toBe(1);

    first.close();
    await waitFor(async () => hub.clientCount === 0, { what: 'no client' });
    const again = await connect();
    expect(again.status).toBe(200);
  });

  it('keeps test traffic off the eventflow:updates channel of the running stack', async () => {
    expect(t.app.get(AppConfig).eventUpdatesChannel).toBe(
      TEST_EVENT_UPDATES_CHANNEL,
    );
    expect(TEST_EVENT_UPDATES_CHANNEL).not.toBe(EVENT_UPDATES_CHANNEL);

    const listener = new Redis(process.env.REDIS_URL as string);
    const onStackChannel: string[] = [];
    const onTestChannel: string[] = [];
    listener.on('message', (channel: string, message: string) => {
      (channel === EVENT_UPDATES_CHANNEL ? onStackChannel : onTestChannel).push(
        message,
      );
    });
    try {
      await listener.subscribe(
        EVENT_UPDATES_CHANNEL,
        TEST_EVENT_UPDATES_CHANNEL,
      );
      const id = await ingest();
      await waitFor(async () => onTestChannel.some((m) => m.includes(id)), {
        what: 'the update on the test channel',
      });
      await sleep(200);
      // The compose stack may publish its own updates meanwhile; none of
      // them may be this test's event.
      expect(onStackChannel.filter((m) => m.includes(id))).toEqual([]);
    } finally {
      await listener.quit();
    }
  });
});
