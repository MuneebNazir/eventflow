import { Injectable } from '@nestjs/common';
import { PAYLOAD_PREVIEW_LENGTH, type EnrichResult } from '@eventflow/shared';
import type { EventSnapshot } from '../common/event-updates.publisher';
import { PrismaService } from '../common/prisma.service';

/**
 * Columns returned wherever a status change is published: the list shape of
 * the dashboard (EventListItem), so the stream can forward a message as is.
 * Every status change is a raw `UPDATE ... RETURNING` because the payload
 * preview is computed by Postgres (`left(payload::text, 200)`), exactly as
 * GET /api/events computes it.
 */
export const SNAPSHOT_RETURNING = `id, source, event_type AS "eventType", status::text AS status,
  attempt_count AS "attemptCount", replay_count AS "replayCount",
  idempotency_key AS "idempotencyKey",
  left(payload::text, ${PAYLOAD_PREVIEW_LENGTH}) AS "payloadPreview",
  last_error AS "lastError", latency_ms AS "latencyMs",
  received_at AS "receivedAt", completed_at AS "completedAt"`;

/** The event fields the processor needs. */
export interface EventForProcessing extends EventSnapshot {
  payload: unknown;
}

/** One row of event_attempts, written for every processing attempt. */
export interface AttemptRecord {
  replayNo: number;
  attemptNo: number;
  httpStatus: number | null;
  durationMs: number;
  startedAt: Date;
}

export interface FailureRecord extends AttemptRecord {
  errorMessage: string;
  errorStack: string | null;
}

export type DeadReason = 'MAX_ATTEMPTS' | 'UNRECOVERABLE';

export interface PendingEventRef {
  id: string;
  replayCount: number;
}

export interface ReplayedEvent {
  snapshot: EventSnapshot;
  /** replay_count before the replay, i.e. the id suffix of the DLQ job. */
  previousReplayCount: number;
}

/**
 * Status transitions of an event row. Every multi-row change runs in one
 * transaction, and every method that changes the status returns the new
 * snapshot so the caller can publish it.
 */
@Injectable()
export class EventsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findForProcessing(id: string): Promise<EventForProcessing | null> {
    const rows = await this.prisma.$queryRawUnsafe<EventForProcessing[]>(
      `SELECT ${SNAPSHOT_RETURNING}, payload FROM events WHERE id = $1::uuid`,
      id,
    );
    return rows[0] ?? null;
  }

  /**
   * PENDING / RETRYING / PROCESSING -> PROCESSING for the given replay, and
   * records the attempt number. Returns null when the row is in another state
   * or belongs to another replay, so a stale job does nothing. PROCESSING is
   * allowed because a job that stalled (worker killed mid-attempt) is run
   * again by BullMQ.
   */
  async markProcessing(
    id: string,
    replayCount: number,
    attemptNo: number,
  ): Promise<EventSnapshot | null> {
    const rows = await this.prisma.$queryRawUnsafe<EventSnapshot[]>(
      `UPDATE events
          SET status = 'PROCESSING', attempt_count = $3
        WHERE id = $1::uuid
          AND replay_count = $2
          AND status IN ('PENDING', 'RETRYING', 'PROCESSING')
        RETURNING ${SNAPSHOT_RETURNING}`,
      id,
      replayCount,
      attemptNo,
    );
    return rows[0] ?? null;
  }

  /** SUCCEEDED, result, latency and completion time, plus the attempt row. */
  async markSucceeded(
    event: { id: string; receivedAt: Date },
    result: EnrichResult,
    attempt: AttemptRecord,
  ): Promise<EventSnapshot> {
    const completedAt = new Date();
    const latencyMs = Math.max(
      0,
      completedAt.getTime() - event.receivedAt.getTime(),
    );
    const [rows] = await this.prisma.$transaction([
      this.prisma.$queryRawUnsafe<EventSnapshot[]>(
        `UPDATE events
            SET status = 'SUCCEEDED', result = $2::jsonb, last_error = NULL,
                completed_at = $3, latency_ms = $4
          WHERE id = $1::uuid
          RETURNING ${SNAPSHOT_RETURNING}`,
        event.id,
        JSON.stringify(result),
        completedAt,
        latencyMs,
      ),
      this.prisma.eventAttempt.create({
        data: {
          eventId: event.id,
          ...attempt,
          outcome: 'SUCCEEDED',
          errorMessage: null,
          errorStack: null,
        },
      }),
    ]);
    return single(rows, event.id);
  }

  /** The FAILED attempt row and RETRYING, in one transaction. */
  async markRetrying(
    id: string,
    failure: FailureRecord,
  ): Promise<EventSnapshot> {
    const [rows] = await this.prisma.$transaction([
      this.setFailedStatus(id, 'RETRYING', failure.errorMessage),
      this.failedAttempt(id, failure),
    ]);
    return single(rows, id);
  }

  /**
   * Final failure: the FAILED attempt row, DEAD and the dead_letters row, in
   * one transaction.
   */
  async markDead(
    id: string,
    failure: FailureRecord,
    reason: DeadReason,
  ): Promise<EventSnapshot> {
    const [rows] = await this.prisma.$transaction([
      this.setFailedStatus(id, 'DEAD', failure.errorMessage),
      this.failedAttempt(id, failure),
      this.prisma.deadLetter.create({
        data: {
          eventId: id,
          reason,
          errorMessage: failure.errorMessage,
          errorStack: failure.errorStack,
          attemptsMade: failure.attemptNo,
        },
      }),
    ]);
    return single(rows, id);
  }

  /**
   * DEAD -> PENDING with replay_count + 1 and attempt_count 0, as one
   * conditional UPDATE, and stamps replayed_at on the open dead letter in the
   * same statement. Returns null when the event is not DEAD (or does not
   * exist), so of two simultaneous calls exactly one gets a row back.
   */
  async replay(id: string): Promise<ReplayedEvent | null> {
    const rows = await this.prisma.$queryRawUnsafe<EventSnapshot[]>(
      `WITH replayed AS (
         UPDATE events
            SET status = 'PENDING', replay_count = replay_count + 1,
                attempt_count = 0, last_error = NULL, result = NULL,
                latency_ms = NULL, completed_at = NULL
          WHERE id = $1::uuid AND status = 'DEAD'
          RETURNING ${SNAPSHOT_RETURNING}
       ), stamped AS (
         UPDATE dead_letters SET replayed_at = now()
          WHERE event_id IN (SELECT id FROM replayed) AND replayed_at IS NULL
       )
       SELECT * FROM replayed`,
      id,
    );
    const snapshot = rows[0];
    if (!snapshot) return null;
    return { snapshot, previousReplayCount: snapshot.replayCount - 1 };
  }

  async exists(id: string): Promise<boolean> {
    const row = await this.prisma.event.findUnique({
      where: { id },
      select: { id: true },
    });
    return row !== null;
  }

  /** PENDING events received more than `olderThanSeconds` ago, oldest first. */
  findStalePending(
    olderThanSeconds: number,
    limit: number,
  ): Promise<PendingEventRef[]> {
    return this.prisma.$queryRaw<PendingEventRef[]>`
      SELECT id, replay_count AS "replayCount"
        FROM events
       WHERE status = 'PENDING'
         AND received_at < now() - make_interval(secs => ${olderThanSeconds})
       ORDER BY received_at
       LIMIT ${limit}`;
  }

  /** Deletes events received more than `olderThanHours` ago (cascades). */
  async deleteOlderThan(olderThanHours: number): Promise<number> {
    const { count } = await this.prisma.event.deleteMany({
      where: {
        receivedAt: { lt: new Date(Date.now() - olderThanHours * 3_600_000) },
      },
    });
    return count;
  }

  private setFailedStatus(
    id: string,
    status: 'RETRYING' | 'DEAD',
    lastError: string,
  ) {
    return this.prisma.$queryRawUnsafe<EventSnapshot[]>(
      `UPDATE events SET status = $2::event_status, last_error = $3
        WHERE id = $1::uuid
        RETURNING ${SNAPSHOT_RETURNING}`,
      id,
      status,
      lastError,
    );
  }

  private failedAttempt(eventId: string, failure: FailureRecord) {
    return this.prisma.eventAttempt.create({
      data: {
        eventId,
        replayNo: failure.replayNo,
        attemptNo: failure.attemptNo,
        outcome: 'FAILED',
        httpStatus: failure.httpStatus,
        errorMessage: failure.errorMessage,
        errorStack: failure.errorStack,
        durationMs: failure.durationMs,
        startedAt: failure.startedAt,
      },
    });
  }
}

/**
 * The one row an UPDATE by primary key returned. A raw UPDATE of a missing
 * row returns nothing instead of throwing like Prisma's update; in these
 * transactions the attempt insert then fails on its foreign key, so this is
 * only a guard for the types.
 */
function single(rows: EventSnapshot[], id: string): EventSnapshot {
  const row = rows[0];
  if (!row) throw new Error(`event ${id} not found`);
  return row;
}
