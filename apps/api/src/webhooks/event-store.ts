import { Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import type { EventStatus } from '@eventflow/shared';

export interface NewEvent {
  id: string;
  source: string;
  idempotencyKey: string;
  eventType: string | null;
  /** Raw JSON text of the request body, stored as jsonb. */
  payloadJson: string;
}

export interface InsertedEvent {
  id: string;
  source: string;
  eventType: string | null;
  status: EventStatus;
  attemptCount: number;
  replayCount: number;
  receivedAt: Date;
}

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
    const rows = await this.prisma.$queryRaw<InsertedEvent[]>`
      INSERT INTO events (id, source, idempotency_key, event_type, payload)
      VALUES (${event.id}::uuid, ${event.source}, ${event.idempotencyKey},
              ${event.eventType}, ${event.payloadJson}::jsonb)
      ON CONFLICT (source, idempotency_key) DO NOTHING
      RETURNING id, source, event_type AS "eventType", status::text AS status,
                attempt_count AS "attemptCount", replay_count AS "replayCount",
                received_at AS "receivedAt"`;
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
