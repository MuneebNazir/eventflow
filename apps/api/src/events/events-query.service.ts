import { Injectable, NotFoundException } from '@nestjs/common';
import {
  PAYLOAD_PREVIEW_LENGTH,
  type DeadLetterItem,
  type EnrichResult,
  type EventAttemptItem,
  type EventDetail,
  type EventListItem,
  type EventListQuery,
  type EventListResponse,
  type EventStatus,
} from '@eventflow/shared';
import { PrismaService } from '../common/prisma.service';

/** Columns of a list row. `cursorAt` keeps received_at's microseconds. */
const LIST_COLUMNS = `id, source, event_type AS "eventType", status::text AS status,
  attempt_count AS "attemptCount", replay_count AS "replayCount",
  idempotency_key AS "idempotencyKey",
  left(payload::text, ${PAYLOAD_PREVIEW_LENGTH}) AS "payloadPreview",
  last_error AS "lastError", latency_ms AS "latencyMs",
  received_at AS "receivedAt", completed_at AS "completedAt",
  to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"`;

interface ListRow {
  id: string;
  source: string;
  eventType: string | null;
  status: EventStatus;
  attemptCount: number;
  replayCount: number;
  idempotencyKey: string;
  payloadPreview: string;
  lastError: string | null;
  latencyMs: number | null;
  receivedAt: Date;
  completedAt: Date | null;
  cursorAt: string;
}

/** Position after the last row of a page: (received_at, id), newest first. */
interface Cursor {
  receivedAt: string;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Opaque cursor: base64url of `{receivedAt}|{id}`. */
export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(`${cursor.receivedAt}|${cursor.id}`).toString('base64url');
}

/** Decodes a cursor, or returns null when it was not made by encodeCursor. */
export function decodeCursor(value: string): Cursor | null {
  const [receivedAt, id, extra] = Buffer.from(value, 'base64url')
    .toString('utf8')
    .split('|');
  if (extra !== undefined || !receivedAt || !id) return null;
  if (!CURSOR_TIME.test(receivedAt) || !UUID.test(id)) return null;
  return { receivedAt, id };
}

/** Escapes the LIKE wildcards (and the escape character) in user text. */
function likeLiteral(value: string): string {
  return value.replace(/[%_\\]/g, (char) => '\\' + char);
}

function toListItem(row: ListRow): EventListItem {
  return {
    id: row.id,
    source: row.source,
    eventType: row.eventType,
    status: row.status,
    attemptCount: row.attemptCount,
    replayCount: row.replayCount,
    idempotencyKey: row.idempotencyKey,
    lastError: row.lastError,
    latencyMs: row.latencyMs,
    receivedAt: row.receivedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    payloadPreview: row.payloadPreview,
  };
}

/** A cursor that encodeCursor did not produce (answered with 400). */
export class InvalidCursorError extends Error {}

/** Read side of the dashboard: GET /api/events and GET /api/events/:id. */
@Injectable()
export class EventsQueryService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Newest first by (received_at, id). Keyset pagination: the cursor holds
   * the last row's received_at with microseconds (a JavaScript Date would
   * drop them and skip or repeat rows) and its id.
   */
  async list(query: EventListQuery): Promise<EventListResponse> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    const param = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };

    if (query.status) {
      conditions.push(`status = ${param(query.status)}::event_status`);
    }
    if (query.source) conditions.push(`source = ${param(query.source)}`);
    if (query.q) {
      const text = likeLiteral(query.q);
      conditions.push(
        `(id::text LIKE ${param(`${text.toLowerCase()}%`)}` +
          ` OR idempotency_key ILIKE ${param(`%${text}%`)})`,
      );
    }
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor);
      if (!cursor) throw new InvalidCursorError('Invalid cursor');
      conditions.push(
        `(received_at, id) < (${param(cursor.receivedAt)}::timestamptz, ${param(cursor.id)}::uuid)`,
      );
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    // One extra row tells whether another page exists.
    const rows = await this.prisma.$queryRawUnsafe<ListRow[]>(
      `SELECT ${LIST_COLUMNS} FROM events ${where}
        ORDER BY received_at DESC, id DESC
        LIMIT ${param(query.limit + 1)}`,
      ...params,
    );
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map(toListItem),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor({ receivedAt: last.cursorAt, id: last.id })
          : null,
    };
  }

  /** The event with its full payload and result, attempts and dead letter. */
  async detail(id: string): Promise<EventDetail> {
    const event = await this.prisma.event.findUnique({
      where: { id },
      include: {
        attempts: { orderBy: [{ replayNo: 'asc' }, { attemptNo: 'asc' }] },
        deadLetters: { orderBy: { failedAt: 'desc' }, take: 1 },
      },
    });
    if (!event) throw new NotFoundException('Event not found');

    const attempts: EventAttemptItem[] = event.attempts.map((attempt) => ({
      id: attempt.id.toString(),
      replayNo: attempt.replayNo,
      attemptNo: attempt.attemptNo,
      outcome: attempt.outcome as EventAttemptItem['outcome'],
      httpStatus: attempt.httpStatus,
      errorMessage: attempt.errorMessage,
      errorStack: attempt.errorStack,
      durationMs: attempt.durationMs,
      startedAt: attempt.startedAt.toISOString(),
    }));
    const dead = event.deadLetters[0];
    const deadLetter: DeadLetterItem | null = dead
      ? {
          id: dead.id,
          reason: dead.reason as DeadLetterItem['reason'],
          errorMessage: dead.errorMessage,
          errorStack: dead.errorStack,
          attemptsMade: dead.attemptsMade,
          failedAt: dead.failedAt.toISOString(),
          replayedAt: dead.replayedAt?.toISOString() ?? null,
        }
      : null;

    return {
      id: event.id,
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
      payload: event.payload,
      result: (event.result as EnrichResult | null) ?? null,
      attempts,
      deadLetter,
    };
  }
}
