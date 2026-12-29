import {
  Injectable,
  Logger,
  type MessageEvent,
  OnApplicationShutdown,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { Observable, type Subscriber } from 'rxjs';
import {
  eventUpdateMessageSchema,
  toEventListItem,
  type StatsResponse,
  type StreamEventType,
} from '@eventflow/shared';
import { AppConfig } from '../config/app-config.service';
import { StatsService } from '../stats/stats.service';

/** A comment line is sent to every client this often. */
export const HEARTBEAT_INTERVAL_MS = 15_000;
/** Stats are recomputed at most this often, and only after a change. */
export const STATS_MIN_INTERVAL_MS = 1_000;
/** Window of the stats pushed on the stream (the dashboard cards). */
export const STREAM_STATS_WINDOW = '24h';

interface StreamClient {
  /** Set once Nest subscribes to the client's Observable. */
  sink: Subscriber<MessageEvent> | null;
}

/**
 * Fan-out behind GET /api/stream. One dedicated Redis connection per API
 * process subscribes to the updates channel; every message is forwarded to
 * every connected client as an `event` message (the row in list shape), and
 * marks the stats as changed. Stats are recomputed at most once per second,
 * only when something changed, and only while a client is connected.
 */
@Injectable()
export class StreamHub
  implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown
{
  private readonly logger = new Logger(StreamHub.name);
  private readonly clients = new Set<StreamClient>();
  private subscriber: Redis | null = null;

  private statsDirty = false;
  private statsRunning = false;
  private statsTimer: NodeJS.Timeout | null = null;
  private lastStatsAt = 0;

  constructor(
    private readonly config: AppConfig,
    private readonly stats: StatsService,
  ) {}

  onModuleInit(): void {
    // A subscribed connection cannot run other commands, so it is not the
    // shared REDIS client. No retry limit: SUBSCRIBE waits for Redis, and
    // ioredis subscribes again after a reconnect.
    const subscriber = new Redis(this.config.redisUrl, {
      connectionName: 'eventflow-stream',
      maxRetriesPerRequest: null,
    });
    subscriber.on('message', (_channel: string, raw: string) =>
      this.onMessage(raw),
    );
    subscriber.on('error', (error: Error) =>
      this.logger.warn({ err: error }, 'stream subscriber error'),
    );
    subscriber.subscribe(this.config.eventUpdatesChannel).catch((error) => {
      this.logger.error({ err: error }, 'subscribing to updates failed');
    });
    this.subscriber = subscriber;
  }

  /** Connected clients (tests and logs). */
  get clientCount(): number {
    return this.clients.size;
  }

  /** `message` listeners on the subscriber connection (tests). */
  get subscriberListenerCount(): number {
    return this.subscriber?.listenerCount('message') ?? 0;
  }

  /**
   * Registers a client and returns its stream. 503 when STREAM_MAX_CLIENTS
   * are connected. The slot is taken here, before Nest subscribes, and freed
   * exactly once when `signal` aborts (disconnect, completion or error; Nest
   * aborts it on every exit path, even when it never subscribes) or when the
   * Observable is torn down.
   */
  connect(signal: AbortSignal): Observable<MessageEvent> {
    if (this.clients.size >= this.config.streamMaxClients) {
      throw new ServiceUnavailableException(
        'Too many stream connections, try again later',
      );
    }
    const client: StreamClient = { sink: null };
    this.clients.add(client);
    const release = () => {
      this.clients.delete(client);
      client.sink = null;
    };
    if (signal.aborted) release();
    else signal.addEventListener('abort', release, { once: true });

    return new Observable<MessageEvent>((sink) => {
      if (!this.clients.has(client)) {
        sink.complete();
        return undefined;
      }
      client.sink = sink;
      const heartbeat = setInterval(
        () => sink.next({ comment: 'heartbeat' }),
        HEARTBEAT_INTERVAL_MS,
      );
      return () => {
        clearInterval(heartbeat);
        signal.removeEventListener('abort', release);
        release();
      };
    });
  }

  private onMessage(raw: string): void {
    if (this.clients.size === 0) return;
    let message;
    try {
      message = eventUpdateMessageSchema.safeParse(JSON.parse(raw));
    } catch {
      message = null;
    }
    if (!message?.success) {
      this.logger.warn('ignored a malformed update message');
      return;
    }
    this.broadcast('event', toEventListItem(message.data));
    this.statsChanged();
  }

  private broadcast(type: StreamEventType, data: object): void {
    for (const client of this.clients) {
      client.sink?.next({ type, data });
    }
  }

  /** Leading-edge throttle: now if the last run is 1 s old, else later. */
  private statsChanged(): void {
    this.statsDirty = true;
    if (this.statsTimer || this.statsRunning) return;
    const wait = Math.max(
      0,
      this.lastStatsAt + STATS_MIN_INTERVAL_MS - Date.now(),
    );
    this.statsTimer = setTimeout(() => void this.pushStats(), wait);
  }

  private async pushStats(): Promise<void> {
    this.statsTimer = null;
    if (!this.statsDirty || this.clients.size === 0) {
      this.statsDirty = false;
      return;
    }
    this.statsDirty = false;
    this.statsRunning = true;
    this.lastStatsAt = Date.now();
    try {
      const stats: StatsResponse =
        await this.stats.compute(STREAM_STATS_WINDOW);
      this.broadcast('stats', stats);
    } catch (error) {
      this.logger.warn({ err: error }, 'computing stream stats failed');
    } finally {
      this.statsRunning = false;
      if (this.statsDirty) this.statsChanged();
    }
  }

  /** Ends every open stream so the HTTP server can close. */
  onModuleDestroy(): void {
    if (this.statsTimer) clearTimeout(this.statsTimer);
    this.statsTimer = null;
    const sinks = Array.from(this.clients, (client) => client.sink);
    this.clients.clear();
    for (const sink of sinks) sink?.complete();
  }

  async onApplicationShutdown(): Promise<void> {
    const subscriber = this.subscriber;
    this.subscriber = null;
    if (!subscriber) return;
    try {
      await subscriber.quit();
    } catch {
      subscriber.disconnect();
    }
  }
}
