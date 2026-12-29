import type { EventListItem, EventStatus } from '@eventflow/shared';
import { E2eContext, leadPayload } from './e2e-helpers';
import { openStream, type SseConnection } from './sse-client';

/** GET /api/stream on the running api container, fed by the real worker. */
describe('Live stream (e2e, Docker stack)', () => {
  const t = new E2eContext();
  let stream: SseConnection | undefined;

  afterEach(async () => {
    stream?.close();
    await t.cleanup();
  });
  afterAll(() => t.close());

  it('a client sees a new event go from PENDING to SUCCEEDED, in order', async () => {
    stream = await openStream(t.env.apiUrl);
    expect(stream.status).toBe(200);
    expect(stream.headers['content-type']).toMatch(/^text\/event-stream/);

    const response = await t.postWebhook(JSON.stringify(leadPayload()));
    expect(response.status).toBe(202);
    const eventId = response.body.eventId as string;
    t.track(eventId);

    await stream.waitForMessage<EventListItem>(
      'event',
      (item) => item.id === eventId && item.status === 'SUCCEEDED',
      10_000,
    );
    const statuses: EventStatus[] = stream
      .messages<EventListItem>('event')
      .filter((item) => item.id === eventId)
      .map((item) => item.status);

    // PENDING (published by the api) arrives before SUCCEEDED, and
    // SUCCEEDED is the last message for the event. PROCESSING, published by
    // the worker, may come before or after PENDING: the api publishes after
    // the enqueue (docs/SPEC.md flow), so the worker can win that race.
    expect(statuses[0] === 'PENDING' || statuses[1] === 'PENDING').toBe(true);
    expect(statuses.indexOf('PENDING')).toBeLessThan(
      statuses.indexOf('SUCCEEDED'),
    );
    expect(statuses.at(-1)).toBe('SUCCEEDED');
    expect(statuses.filter((s) => s === 'SUCCEEDED')).toHaveLength(1);
    expect(new Set(statuses)).toEqual(
      new Set<EventStatus>(['PENDING', 'PROCESSING', 'SUCCEEDED']),
    );
  });
});
