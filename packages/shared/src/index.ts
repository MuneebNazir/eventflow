/**
 * Types and validation schemas shared by apps/api and apps/web.
 * Session 1 only defines the pieces the scaffold needs; later sessions add
 * the webhook, event, stats and stream types from docs/SPEC.md.
 */

/** Values of the Postgres enum `event_status` (docs/SPEC.md, DATABASE). */
export const EVENT_STATUSES = [
  'PENDING',
  'PROCESSING',
  'RETRYING',
  'SUCCEEDED',
  'DEAD',
] as const;

export type EventStatus = (typeof EVENT_STATUSES)[number];

/** Body of GET /health. */
export interface HealthResponse {
  status: 'ok';
}
