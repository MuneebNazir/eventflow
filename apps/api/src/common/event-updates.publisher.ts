import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import {
  EVENT_UPDATES_CHANNEL,
  type EventStatus,
  type EventUpdateMessage,
} from '@eventflow/shared';
import { REDIS } from './redis.module';

/** The event columns a status-change message is built from. */
export interface EventSnapshot {
  id: string;
  source: string;
  eventType: string | null;
  status: EventStatus;
  attemptCount: number;
  replayCount: number;
  lastError: string | null;
  latencyMs: number | null;
  receivedAt: Date;
  completedAt: Date | null;
}

/** Publishes one JSON message to `eventflow:updates` per status change. */
@Injectable()
export class EventUpdatesPublisher {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async publish(event: EventSnapshot): Promise<void> {
    const message: EventUpdateMessage = {
      type: 'event.updated',
      eventId: event.id,
      source: event.source,
      eventType: event.eventType,
      status: event.status,
      attemptCount: event.attemptCount,
      replayCount: event.replayCount,
      lastError: event.lastError,
      latencyMs: event.latencyMs,
      receivedAt: event.receivedAt.toISOString(),
      completedAt: event.completedAt?.toISOString() ?? null,
      publishedAt: new Date().toISOString(),
    };
    await this.redis.publish(EVENT_UPDATES_CHANNEL, JSON.stringify(message));
  }
}
