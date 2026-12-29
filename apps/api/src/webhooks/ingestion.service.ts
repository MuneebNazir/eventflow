import { createHash, randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { WebhookResponse, WebhookSource } from '@eventflow/shared';
import { EventUpdatesPublisher } from '../common/event-updates.publisher';
import { REDIS } from '../common/redis.module';
import { EventsQueueProducer } from '../queue/events-queue.producer';
import { EventStore } from './event-store';

/** Lifetime of an idempotency key in Redis: 24 hours. */
export const IDEMPOTENCY_TTL_SECONDS = 86_400;

export interface IngestInput {
  source: WebhookSource;
  rawBody: Buffer;
  /** The parsed JSON body. */
  payload: unknown;
  /** Value of X-Idempotency-Key, if sent. */
  idempotencyKeyHeader: string | undefined;
}

export interface IngestResult {
  response: WebhookResponse;
  /** 202 for a new event, 200 for a duplicate. */
  httpStatus: 200 | 202;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Idempotency key: the X-Idempotency-Key header, else `payload.id`, else the
 * sha256 of the raw body (docs/SPEC.md, INGESTION).
 */
export function deriveIdempotencyKey(
  header: string | undefined,
  payload: unknown,
  rawBody: Buffer,
): string {
  const fromHeader = header?.trim();
  if (fromHeader) return fromHeader;
  if (isRecord(payload)) {
    const id = payload.id;
    if (typeof id === 'string' && id.length > 0) return id;
    if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  }
  return createHash('sha256').update(rawBody).digest('hex');
}

/** `payload.type`, else `payload.eventType`, when it is a string. */
export function deriveEventType(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  for (const field of ['type', 'eventType']) {
    const value = payload[field];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

export function idempotencyRedisKey(source: string, key: string): string {
  return `idem:${source}:${key}`;
}

/**
 * The ingestion flow after the signature check: generate the event id, Redis
 * SET NX, Postgres insert that skips on conflict, enqueue, publish. The four
 * failure rules of docs/SPEC.md are marked below.
 */
@Injectable()
export class IngestionService {
  private readonly logger = new Logger(IngestionService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly store: EventStore,
    private readonly queue: EventsQueueProducer,
    private readonly publisher: EventUpdatesPublisher,
  ) {}

  /**
   * @param onEventId called as soon as the request's event id is known (the
   *   new one, or the stored one for a duplicate), so the caller can tag logs.
   */
  async ingest(
    input: IngestInput,
    onEventId: (eventId: string) => void,
  ): Promise<IngestResult> {
    const { source, rawBody, payload } = input;
    const idempotencyKey = deriveIdempotencyKey(
      input.idempotencyKeyHeader,
      payload,
      rawBody,
    );
    const redisKey = idempotencyRedisKey(source, idempotencyKey);
    const eventId = randomUUID();

    // SET NX EX 86400, with GET so a taken key returns its event id in the
    // same round trip (Redis >= 7). null means this request set the key.
    const storedId = await this.redis.set(
      redisKey,
      eventId,
      'EX',
      IDEMPOTENCY_TTL_SECONDS,
      'NX',
      'GET',
    );
    if (storedId !== null) {
      // Rule 1: Redis says the key exists. 200 with the stored event id.
      onEventId(storedId);
      this.logger.log(
        { source, outcome: 'duplicate', via: 'redis' },
        'duplicate webhook',
      );
      return this.duplicate(storedId);
    }
    onEventId(eventId);

    let inserted;
    try {
      inserted = await this.store.insertIfAbsent({
        id: eventId,
        source,
        idempotencyKey,
        eventType: deriveEventType(payload),
        payloadJson: rawBody.toString('utf8'),
      });
    } catch (error) {
      // Rule 3: the insert failed for another reason. Free the key so the
      // sender's retry is not mistaken for a duplicate, and return 500.
      this.logger.error({ err: error, source }, 'event insert failed');
      await this.releaseKey(redisKey);
      throw new InternalServerErrorException('Could not store the event');
    }

    if (inserted === null) {
      // Rule 2: unique conflict, so the row exists but the Redis key had been
      // lost. Answer with the stored id and put it back in Redis.
      const existingId = await this.store.findIdByKey(source, idempotencyKey);
      if (existingId === null) {
        // The conflicting row was deleted between the insert and the read.
        await this.releaseKey(redisKey);
        throw new InternalServerErrorException('Could not store the event');
      }
      onEventId(existingId);
      await this.redis.set(redisKey, existingId, 'EX', IDEMPOTENCY_TTL_SECONDS);
      this.logger.log(
        { source, outcome: 'duplicate', via: 'postgres' },
        'duplicate webhook',
      );
      return this.duplicate(existingId);
    }

    try {
      await this.queue.enqueue(eventId, inserted.replayCount);
    } catch (error) {
      // Rule 4: the row is stored as PENDING; the sweeper enqueues it later.
      this.logger.error(
        { err: error, source },
        'enqueue failed, left for the sweeper',
      );
    }

    try {
      await this.publisher.publish({
        ...inserted,
        lastError: null,
        latencyMs: null,
        completedAt: null,
      });
    } catch (error) {
      // Live updates are best effort; the event itself is safe.
      this.logger.warn({ err: error, source }, 'publishing the update failed');
    }

    this.logger.log({ source, outcome: 'accepted' }, 'webhook accepted');
    return { httpStatus: 202, response: { eventId, status: 'accepted' } };
  }

  private duplicate(eventId: string): IngestResult {
    return { httpStatus: 200, response: { eventId, status: 'duplicate' } };
  }

  private async releaseKey(redisKey: string): Promise<void> {
    try {
      await this.redis.del(redisKey);
    } catch (error) {
      // The key expires on its own after 24 hours.
      this.logger.error({ err: error }, 'could not delete the idempotency key');
    }
  }
}
