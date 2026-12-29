import { randomUUID } from 'node:crypto';
import type { EventDetail, EventStatus } from '@eventflow/shared';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import request from 'supertest';
import { e2eEnvironment, type E2eEnvironment } from './e2e-env';
import { signedHeaders } from './signing';
import { waitFor } from './wait';

/** Queue names from docs/SPEC.md (same values as src/queue/queue.constants.ts). */
const EVENTS_QUEUE = 'events';
const EVENTS_DLQ = 'events-dlq';

/** A lead payload with a unique `id`, so every call is a new event. */
export function leadPayload(extra: Record<string, unknown> = {}): {
  id: string;
} & Record<string, unknown> {
  return {
    id: `e2e_${randomUUID()}`,
    type: 'lead.created',
    name: 'Grace Hopper',
    email: 'grace@navy.example.com',
    company: 'Compiler Labs',
    size: 80,
    budget: '15000 USD',
    message: 'We need pricing for 30 seats this quarter.',
    ...extra,
  };
}

/**
 * Connections to the running stack for one test file, plus a list of the
 * events the file created so `cleanup()` can delete them.
 */
export class E2eContext {
  readonly env: E2eEnvironment = e2eEnvironment();
  readonly db = new Pool({ connectionString: this.env.databaseUrl, max: 4 });
  readonly redis = new Redis(this.env.redisUrl, { maxRetriesPerRequest: 3 });
  readonly eventsQueue = new Queue(EVENTS_QUEUE, {
    connection: { url: this.env.redisUrl },
  });
  readonly dlq = new Queue(EVENTS_DLQ, {
    connection: { url: this.env.redisUrl },
  });
  private readonly created = new Set<string>();

  /** supertest agent on the api container. */
  api() {
    return request(this.env.apiUrl);
  }

  /** Remembers an event id for cleanup(). */
  track(eventId: string | null | undefined): void {
    if (eventId) this.created.add(eventId);
  }

  /** POST /webhooks/{source} with a correct signature (unless overridden). */
  postWebhook(
    body: string,
    options: {
      source?: string;
      secret?: string;
      timestamp?: number;
      idempotencyKey?: string;
    } = {},
  ) {
    const headers = signedHeaders(
      options.secret ?? this.env.webhookSecretDemo,
      body,
      { timestamp: options.timestamp, idempotencyKey: options.idempotencyKey },
    );
    return this.api()
      .post(`/webhooks/${options.source ?? 'demo'}`)
      .set(headers)
      .send(body);
  }

  /** GET /api/events/:id (404 -> undefined). */
  async getEvent(eventId: string): Promise<EventDetail | undefined> {
    const response = await this.api().get(`/api/events/${eventId}`);
    if (response.status === 404) return undefined;
    if (response.status !== 200) {
      throw new Error(`GET /api/events/${eventId} answered ${response.status}`);
    }
    return response.body as EventDetail;
  }

  /** Polls GET /api/events/:id until the event has `status`. */
  waitForStatus(
    eventId: string,
    status: EventStatus,
    timeoutMs: number,
    extra: (event: EventDetail) => boolean = () => true,
  ): Promise<EventDetail> {
    return waitFor(
      async () => {
        const event = await this.getEvent(eventId);
        return event && event.status === status && extra(event)
          ? event
          : undefined;
      },
      { timeoutMs, intervalMs: 100, what: `event ${eventId} to be ${status}` },
    );
  }

  /** Rows in `events` for one source and idempotency key. */
  async countRows(source: string, idempotencyKey: string): Promise<number> {
    const { rows } = await this.db.query<{ count: string }>(
      'SELECT count(*) FROM events WHERE source = $1 AND idempotency_key = $2',
      [source, idempotencyKey],
    );
    return Number(rows[0].count);
  }

  /**
   * Deletes every tracked event (attempts and dead letters cascade), its
   * idempotency key and its jobs on both queues, for every replay.
   */
  async cleanup(): Promise<void> {
    const ids = [...this.created];
    this.created.clear();
    if (ids.length > 0) {
      const { rows } = await this.db.query<{
        id: string;
        source: string;
        idempotency_key: string;
        replay_count: number;
      }>(
        'SELECT id, source, idempotency_key, replay_count FROM events WHERE id = ANY($1::uuid[])',
        [ids],
      );
      for (const row of rows) {
        await this.redis.del(`idem:${row.source}:${row.idempotency_key}`);
        for (let replay = 0; replay <= row.replay_count; replay += 1) {
          const jobId = `${row.id}_${replay}`;
          // A job still locked by the worker (a failed test) cannot be
          // removed; it ends on its own and finds no row.
          await this.eventsQueue.remove(jobId).catch(() => 0);
          await this.dlq.remove(jobId).catch(() => 0);
        }
      }
      await this.db.query('DELETE FROM events WHERE id = ANY($1::uuid[])', [
        ids,
      ]);
    }
  }

  /** Cleans up, then closes every connection. */
  async close(): Promise<void> {
    try {
      await this.cleanup();
    } finally {
      await Promise.all([this.eventsQueue.close(), this.dlq.close()]);
      this.redis.disconnect();
      await this.db.end();
    }
  }
}
