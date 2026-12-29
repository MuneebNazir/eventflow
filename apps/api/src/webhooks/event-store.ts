import { Injectable } from '@nestjs/common';
import type { EventSnapshot } from '../common/event-updates.publisher';
import { PrismaService } from '../common/prisma.service';
import { SNAPSHOT_RETURNING } from '../events/events.repository';

export interface NewEvent {
  id: string;
  source: string;
  idempotencyKey: string;
  eventType: string | null;
  /** Raw JSON text of the request body, stored as jsonb. */
  payloadJson: string;
}

/** The new row, in the shape that is published on the updates channel. */
export type InsertedEvent = EventSnapshot;

/** Postgres access for ingestion. The unique (source, idempotency_key) is the truth. */
@Injectable()
export class EventStore {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Inserts the event unless (source, idempotency_key) already exists.
   * Returns the new row, or null when the insert was skipped on that
   * conflict. Any other failure throws.
   */
  async insertIfAbsent(event: NewEvent): Promise<InsertedEvent | null> {
    const rows = await this.prisma.$queryRawUnsafe<InsertedEvent[]>(
      `INSERT INTO events (id, source, idempotency_key, event_type, payload)
       VALUES ($1::uuid, $2, $3, $4, $5::jsonb)
       ON CONFLICT (source, idempotency_key) DO NOTHING
       RETURNING ${SNAPSHOT_RETURNING}`,
      event.id,
      event.source,
      event.idempotencyKey,
      event.eventType,
      event.payloadJson,
    );
    return rows[0] ?? null;
  }

  /** Id of the event stored under (source, idempotency_key), if any. */
  async findIdByKey(
    source: string,
    idempotencyKey: string,
  ): Promise<string | null> {
    const row = await this.prisma.event.findUnique({
      where: { source_idempotencyKey: { source, idempotencyKey } },
      select: { id: true },
    });
    return row?.id ?? null;
  }
}
