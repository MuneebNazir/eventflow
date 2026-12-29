import type { EventListItem, EventStatus } from "@eventflow/shared";
import type { EventFilter } from "./api";

/**
 * Order of states inside one attempt. Messages can arrive out of order (the
 * API publishes PENDING after enqueueing, so the worker's PROCESSING can win
 * the race), and an older snapshot must never overwrite a newer one.
 */
const STATUS_RANK: Record<EventStatus, number> = {
  PENDING: 0,
  PROCESSING: 1,
  RETRYING: 2,
  SUCCEEDED: 3,
  DEAD: 3,
};

/** Compares two snapshots of one event: replay, then attempt, then state. */
export function compareSnapshots(a: EventListItem, b: EventListItem): number {
  return (
    a.replayCount - b.replayCount ||
    a.attemptCount - b.attemptCount ||
    STATUS_RANK[a.status] - STATUS_RANK[b.status]
  );
}

/** The same rule as the API's `q`: id prefix, or part of the idempotency key. */
export function matchesFilter(item: EventListItem, filter: EventFilter): boolean {
  if (filter.status && item.status !== filter.status) return false;
  if (filter.source && item.source !== filter.source) return false;
  const q = filter.q.trim().toLowerCase();
  if (q && !item.id.startsWith(q) && !item.idempotencyKey.toLowerCase().includes(q)) {
    return false;
  }
  return true;
}

/** Newest first, as GET /api/events orders rows (received_at, then id). */
function isBefore(a: EventListItem, b: EventListItem): boolean {
  if (a.receivedAt !== b.receivedAt) return a.receivedAt > b.receivedAt;
  return a.id > b.id;
}

export interface ApplyOptions {
  /** More pages exist on the server (Load more is shown). */
  hasMore: boolean;
}

/**
 * Applies one `event` message from the stream to the loaded rows and returns
 * the new list (the same array when nothing changes):
 * - a known row is updated in place, unless the message is older than it;
 *   it is removed when it no longer matches the active filter;
 * - an unknown row is inserted at its sorted position, only if it matches
 *   the active filter, and not past the last loaded row while more pages
 *   exist (Load more will bring it).
 */
export function applyEventUpdate(
  rows: EventListItem[],
  item: EventListItem,
  filter: EventFilter,
  options: ApplyOptions = { hasMore: false },
): EventListItem[] {
  const index = rows.findIndex((row) => row.id === item.id);
  const matches = matchesFilter(item, filter);

  if (index !== -1) {
    const current = rows[index] as EventListItem;
    if (compareSnapshots(item, current) < 0) return rows;
    if (!matches) return rows.filter((row) => row.id !== item.id);
    const next = rows.slice();
    next[index] = item;
    return next;
  }

  if (!matches) return rows;
  const position = rows.findIndex((row) => isBefore(item, row));
  if (position === -1) {
    if (options.hasMore) return rows;
    return [...rows, item];
  }
  return [...rows.slice(0, position), item, ...rows.slice(position)];
}

/**
 * Appends a page from Load more. A row the stream already inserted keeps
 * whichever snapshot is newer.
 */
export function appendPage(rows: EventListItem[], page: EventListItem[]): EventListItem[] {
  const byId = new Map(rows.map((row, index) => [row.id, index]));
  const next = rows.slice();
  for (const item of page) {
    const index = byId.get(item.id);
    if (index === undefined) {
      byId.set(item.id, next.length);
      next.push(item);
    } else if (compareSnapshots(item, next[index] as EventListItem) > 0) {
      next[index] = item;
    }
  }
  return next;
}
