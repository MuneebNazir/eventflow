/**
 * Types and validation schemas shared by apps/api and apps/web.
 * Names and shapes follow docs/SPEC.md.
 */
import { z } from 'zod';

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

/** Body of GET /health/ready. 200 when both checks are up, 503 otherwise. */
export interface ReadinessResponse {
  status: 'ok' | 'unavailable';
  checks: {
    postgres: 'up' | 'down';
    redis: 'up' | 'down';
  };
}

// --- Ingestion (docs/SPEC.md, INGESTION) ------------------------------------

/** Webhook sources. Each one has a secret in env `WEBHOOK_SECRET_<SOURCE>`. */
export const WEBHOOK_SOURCES = ['demo', 'crm'] as const;

export type WebhookSource = (typeof WEBHOOK_SOURCES)[number];

export function isWebhookSource(value: string): value is WebhookSource {
  return (WEBHOOK_SOURCES as readonly string[]).includes(value);
}

/** 202 body of POST /webhooks/:source for a new event. */
export interface WebhookAcceptedResponse {
  eventId: string;
  status: 'accepted';
}

/** 200 body of POST /webhooks/:source when the idempotency key was seen. */
export interface WebhookDuplicateResponse {
  eventId: string;
  status: 'duplicate';
}

export type WebhookResponse =
  | WebhookAcceptedResponse
  | WebhookDuplicateResponse;

// --- Live updates (docs/SPEC.md, REDIS) --------------------------------------

/** Redis pub/sub channel carrying one message per event status change. */
export const EVENT_UPDATES_CHANNEL = 'eventflow:updates';

/**
 * One message on `eventflow:updates`: a snapshot of the event row right after
 * its status changed. Published by the API (on ingest and replay) and by the
 * worker (on every processing transition). Timestamps are ISO 8601 strings.
 */
export const eventUpdateMessageSchema = z.object({
  type: z.literal('event.updated'),
  eventId: z.uuid(),
  source: z.string(),
  eventType: z.string().nullable(),
  status: z.enum(EVENT_STATUSES),
  attemptCount: z.number().int().nonnegative(),
  replayCount: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  latencyMs: z.number().int().nonnegative().nullable(),
  receivedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
  /** When the change was published. */
  publishedAt: z.iso.datetime(),
});

export type EventUpdateMessage = z.infer<typeof eventUpdateMessageSchema>;
