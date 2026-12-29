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

/** Characters of the payload text in list rows and update messages. */
export const PAYLOAD_PREVIEW_LENGTH = 200;

/**
 * One message on `eventflow:updates`: a snapshot of the event row right after
 * its status changed, with every field of the list shape (EventListItem). Published by the API (on ingest and replay) and by the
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
  idempotencyKey: z.string(),
  lastError: z.string().nullable(),
  latencyMs: z.number().int().nonnegative().nullable(),
  receivedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
  /** First PAYLOAD_PREVIEW_LENGTH characters of the stored payload as text. */
  payloadPreview: z.string(),
  /** When the change was published. */
  publishedAt: z.iso.datetime(),
});

export type EventUpdateMessage = z.infer<typeof eventUpdateMessageSchema>;

// --- n8n contract (docs/SPEC.md, N8N CONTRACT) --------------------------------

/** Lead tiers returned by the n8n workflow. */
export const LEAD_TIERS = ['hot', 'warm', 'cold'] as const;

export type LeadTier = (typeof LEAD_TIERS)[number];

/**
 * Body the worker POSTs to `{N8N_URL}/webhook/eventflow-enrich`, with the
 * shared secret in the `X-EventFlow-Secret` header. `attempt` starts at 1.
 */
export interface EnrichRequest {
  eventId: string;
  source: string;
  eventType: string | null;
  payload: unknown;
  attempt: number;
  replayCount: number;
}

/**
 * The 200 body of the n8n workflow. A body that fails this schema is an
 * unrecoverable failure: retrying would get the same answer.
 */
export const enrichResultSchema = z.object({
  score: z.number().min(0).max(100),
  tier: z.enum(LEAD_TIERS),
  summary: z.string(),
  scoredBy: z.enum(['llm', 'rules']),
  notified: z.boolean(),
});

export type EnrichResult = z.infer<typeof enrichResultSchema>;

// --- Dashboard API (docs/SPEC.md, DASHBOARD API) -------------------------------

/** 202 body of POST /api/events/:id/replay. */
export interface ReplayResponse {
  eventId: string;
  status: 'PENDING';
  replayCount: number;
}

/** Body of GET /api/config. */
export interface ConfigResponse {
  /** true: Simulate and Replay are public behind rate limits. */
  demoMode: boolean;
}

// --- Stats ---------------------------------------------------------------------

/** Accepted values of GET /api/stats?window=. */
export const STATS_WINDOWS = ['1h', '24h', '7d'] as const;

export type StatsWindow = (typeof STATS_WINDOWS)[number];

export const DEFAULT_STATS_WINDOW: StatsWindow = '24h';

/**
 * Body of GET /api/stats and of the stream's `stats` message. `total`,
 * `succeeded`, `dead` and `p95LatencyMs` cover events received inside the
 * window; `queue` and `dlqCount` are current values.
 */
export interface StatsResponse {
  total: number;
  succeeded: number;
  dead: number;
  /** succeeded / (succeeded + dead), 0 to 1. null when both are 0. */
  successRate: number | null;
  /** Jobs on the events queue. */
  queue: { waiting: number; active: number; delayed: number };
  /** Events currently DEAD (open dead letters), whatever their age. */
  dlqCount: number;
  /** 95th percentile (nearest rank) of latency_ms of SUCCEEDED events. */
  p95LatencyMs: number | null;
}

/** succeeded / (succeeded + dead), or null when nothing has finished. */
export function successRate(succeeded: number, dead: number): number | null {
  const finished = succeeded + dead;
  return finished === 0 ? null : succeeded / finished;
}

// --- Events --------------------------------------------------------------------

/** One row of GET /api/events, and the data of the stream's `event` message. */
export interface EventListItem {
  id: string;
  source: string;
  eventType: string | null;
  status: EventStatus;
  attemptCount: number;
  replayCount: number;
  idempotencyKey: string;
  lastError: string | null;
  latencyMs: number | null;
  receivedAt: string;
  completedAt: string | null;
  /** First PAYLOAD_PREVIEW_LENGTH characters of the payload as JSON text. */
  payloadPreview: string;
}

export const EVENTS_PAGE_DEFAULT_LIMIT = 50;
export const EVENTS_PAGE_MAX_LIMIT = 100;

/** Query of GET /api/events. Empty strings count as absent. */
export const eventListQuerySchema = z.object({
  status: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.enum(EVENT_STATUSES).optional(),
  ),
  source: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.enum(WEBHOOK_SOURCES).optional(),
  ),
  /** Matches the start of the event id or any part of the idempotency key. */
  q: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() || undefined : value),
    z.string().max(200).optional(),
  ),
  cursor: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().max(200).optional(),
  ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(EVENTS_PAGE_MAX_LIMIT)
    .default(EVENTS_PAGE_DEFAULT_LIMIT),
});

export type EventListQuery = z.infer<typeof eventListQuerySchema>;

/** Body of GET /api/events: newest first. nextCursor is null on the last page. */
export interface EventListResponse {
  items: EventListItem[];
  nextCursor: string | null;
}

/** One row of event_attempts. */
export interface EventAttemptItem {
  id: string;
  replayNo: number;
  attemptNo: number;
  outcome: 'SUCCEEDED' | 'FAILED';
  httpStatus: number | null;
  errorMessage: string | null;
  errorStack: string | null;
  durationMs: number;
  startedAt: string;
}

/** The latest dead_letters row of an event. */
export interface DeadLetterItem {
  id: string;
  reason: 'MAX_ATTEMPTS' | 'UNRECOVERABLE';
  errorMessage: string;
  errorStack: string | null;
  attemptsMade: number;
  failedAt: string;
  replayedAt: string | null;
}

/** Body of GET /api/events/:id. */
export interface EventDetail extends Omit<EventListItem, 'payloadPreview'> {
  payload: unknown;
  result: EnrichResult | null;
  /** Oldest first, across replays. */
  attempts: EventAttemptItem[];
  /** The most recent dead letter, or null if the event never died. */
  deadLetter: DeadLetterItem | null;
}

// --- Simulator -----------------------------------------------------------------

export const SIMULATE_SCENARIOS = [
  'valid',
  'duplicate',
  'downstream_failure',
] as const;

export type SimulateScenario = (typeof SIMULATE_SCENARIOS)[number];

/** Body of POST /api/simulate. No other field is accepted. */
export const simulateRequestSchema = z.strictObject({
  scenario: z.enum(SIMULATE_SCENARIOS),
});

export type SimulateRequest = z.infer<typeof simulateRequestSchema>;

/** What POST /webhooks/demo answered to one simulated request. */
export interface SimulatedDelivery {
  status: number;
  body: unknown;
}

/**
 * Body of POST /api/simulate. One delivery per request sent: one for valid
 * and downstream_failure, two for duplicate (the same signed request twice).
 * The endpoint answers with the status of the first delivery.
 */
export interface SimulateResponse {
  scenario: SimulateScenario;
  eventId: string | null;
  deliveries: SimulatedDelivery[];
}

// --- Stream (GET /api/stream) ----------------------------------------------------

/** SSE `event:` names sent by GET /api/stream. */
export const STREAM_EVENT_TYPES = ['event', 'stats'] as const;

export type StreamEventType = (typeof STREAM_EVENT_TYPES)[number];

/** Builds the list row carried by a stream `event` message. */
export function toEventListItem(message: EventUpdateMessage): EventListItem {
  return {
    id: message.eventId,
    source: message.source,
    eventType: message.eventType,
    status: message.status,
    attemptCount: message.attemptCount,
    replayCount: message.replayCount,
    idempotencyKey: message.idempotencyKey,
    lastError: message.lastError,
    latencyMs: message.latencyMs,
    receivedAt: message.receivedAt,
    completedAt: message.completedAt,
    payloadPreview: message.payloadPreview,
  };
}
