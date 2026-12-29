import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { EventStatus, EventUpdateMessage } from '@eventflow/shared';
import { AppConfig } from '../config/app-config.service';
import { REDIS } from './redis.module';

/** The event columns a status-change message is built from. */
export interface EventSnapshot {
  id: string;
  source: string;
  eventType: string | null;
  status: EventStatus;
  attemptCount: number;
  replayCount: number;
  idempotencyKey: string;
  /** First PAYLOAD_PREVIEW_LENGTH characters of `payload::text`. */
  payloadPreview: string;
  lastError: string | null;
  latencyMs: number | null;
  receivedAt: Date;
  completedAt: Date | null;
}

/**
 * Publishes one JSON message per status change on the updates channel
 * (`eventflow:updates`; the test suite uses its own channel, see
 * AppConfig.eventUpdatesChannel).
 */
@Injectable()
export class EventUpdatesPublisher {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: AppConfig,
  ) {}

  async publish(event: EventSnapshot): Promise<void> {
    const message: EventUpdateMessage = {
      type: 'event.updated',
      eventId: event.id,
      source: event.source,
      eventType: event.eventType,
      status: event.status,
      attemptCount: event.attemptCount,
      replayCount: event.replayCount,
      idempotencyKey: event.idempotencyKey,
      lastError: event.lastError,
      latencyMs: event.latencyMs,
      receivedAt: event.receivedAt.toISOString(),
      completedAt: event.completedAt?.toISOString() ?? null,
      payloadPreview: event.payloadPreview,
      publishedAt: new Date().toISOString(),
    };
    await this.redis.publish(
      this.config.eventUpdatesChannel,
      JSON.stringify(message),
    );
  }
}
