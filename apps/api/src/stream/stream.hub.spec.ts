import type { MessageEvent } from '@nestjs/common';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { EventUpdateMessage, StatsResponse } from '@eventflow/shared';
import type { AppConfig } from '../config/app-config.service';
import type { StatsService } from '../stats/stats.service';
import {
  HEARTBEAT_INTERVAL_MS,
  STATS_MIN_INTERVAL_MS,
  StreamHub,
} from './stream.hub';

/** StreamHub without Redis: messages are fed to it directly. */
describe('StreamHub', () => {
  const stats: StatsResponse = {
    total: 1,
    succeeded: 1,
    dead: 0,
    successRate: 1,
    queue: { waiting: 0, active: 0, delayed: 0 },
    dlqCount: 0,
    p95LatencyMs: 10,
  };
  let compute: jest.Mock;
  let hub: StreamHub;

  function message(status: EventUpdateMessage['status']): string {
    const update: EventUpdateMessage = {
      type: 'event.updated',
      eventId: '0b9c7f3e-5d7a-4c1e-9a43-2f1d6c8e9b10',
      source: 'demo',
      eventType: 'lead.created',
      status,
      attemptCount: 0,
      replayCount: 0,
      idempotencyKey: 'lead-1',
      lastError: null,
      latencyMs: null,
      receivedAt: '2026-12-29T10:00:00.000Z',
      completedAt: null,
      payloadPreview: '{"id": "lead-1"}',
      publishedAt: '2026-12-29T10:00:00.010Z',
    };
    return JSON.stringify(update);
  }

  function feed(raw: string): void {
    hub['onMessage'](raw);
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    compute = jest.fn().mockResolvedValue(stats);
    hub = new StreamHub(
      { streamMaxClients: 2 } as AppConfig,
      { compute } as unknown as StatsService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function subscribe(controller = new AbortController()) {
    const received: MessageEvent[] = [];
    const subscription = hub
      .connect(controller.signal)
      .subscribe((event) => received.push(event));
    return { received, subscription, controller };
  }

  it('sends a heartbeat comment every 15 seconds', () => {
    const { received, subscription } = subscribe();
    jest.advanceTimersByTime(HEARTBEAT_INTERVAL_MS - 1);
    expect(received).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(received).toEqual([{ comment: 'heartbeat' }]);
    jest.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(received).toHaveLength(2);
    subscription.unsubscribe();
  });

  it('forwards an update as an event message in list shape', () => {
    const { received, subscription } = subscribe();
    feed(message('PENDING'));
    expect(received[0]).toEqual({
      type: 'event',
      data: expect.objectContaining({
        id: '0b9c7f3e-5d7a-4c1e-9a43-2f1d6c8e9b10',
        status: 'PENDING',
        idempotencyKey: 'lead-1',
        payloadPreview: '{"id": "lead-1"}',
      }),
    });
    expect(received[0]?.data).not.toHaveProperty('publishedAt');
    subscription.unsubscribe();
  });

  it('ignores a malformed message', () => {
    const { received, subscription } = subscribe();
    feed('not json');
    feed(JSON.stringify({ type: 'event.updated', eventId: 'x' }));
    expect(received).toEqual([]);
    subscription.unsubscribe();
  });

  it('recomputes stats at most once per second and only after a change', async () => {
    const { received, subscription } = subscribe();
    feed(message('PENDING'));
    await jest.advanceTimersByTimeAsync(0);
    expect(compute).toHaveBeenCalledTimes(1);

    feed(message('PROCESSING'));
    feed(message('SUCCEEDED'));
    await jest.advanceTimersByTimeAsync(STATS_MIN_INTERVAL_MS - 10);
    expect(compute).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(10);
    expect(compute).toHaveBeenCalledTimes(2);

    // Nothing changed since: no more stats.
    await jest.advanceTimersByTimeAsync(5 * STATS_MIN_INTERVAL_MS);
    expect(compute).toHaveBeenCalledTimes(2);
    expect(received.filter((m) => m.type === 'stats')).toHaveLength(2);
    expect(received.filter((m) => m.type === 'event')).toHaveLength(3);
    subscription.unsubscribe();
  });

  it('does no work for updates while nobody is connected', async () => {
    feed(message('PENDING'));
    await jest.advanceTimersByTimeAsync(2 * STATS_MIN_INTERVAL_MS);
    expect(compute).not.toHaveBeenCalled();
  });

  it('refuses a client above the limit with 503 and frees slots on abort and on unsubscribe', () => {
    const a = subscribe();
    const b = subscribe();
    expect(hub.clientCount).toBe(2);
    expect(() => hub.connect(new AbortController().signal)).toThrow(
      ServiceUnavailableException,
    );

    a.controller.abort();
    expect(hub.clientCount).toBe(1);
    b.subscription.unsubscribe();
    expect(hub.clientCount).toBe(0);
    // Aborting after the teardown changes nothing.
    b.controller.abort();
    expect(hub.clientCount).toBe(0);
  });

  it('frees the slot of a client that left before Nest subscribed', () => {
    const controller = new AbortController();
    const stream = hub.connect(controller.signal);
    expect(hub.clientCount).toBe(1);
    controller.abort();
    expect(hub.clientCount).toBe(0);
    const completed = jest.fn();
    stream.subscribe({ complete: completed });
    expect(completed).toHaveBeenCalled();
    expect(hub.clientCount).toBe(0);
  });

  it('ends every open stream on shutdown', () => {
    const completed = jest.fn();
    hub
      .connect(new AbortController().signal)
      .subscribe({ complete: completed });
    hub.onModuleDestroy();
    expect(completed).toHaveBeenCalled();
    expect(hub.clientCount).toBe(0);
  });
});
