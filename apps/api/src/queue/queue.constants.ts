/** Queue names from docs/SPEC.md (REDIS). */
export const EVENTS_QUEUE = 'events';
export const EVENTS_DLQ = 'events-dlq';
export const MAINTENANCE_QUEUE = 'maintenance';

/** Name given to every job on the events queue. */
export const PROCESS_EVENT_JOB = 'process-event';

/** Attempts per job on the events queue, retries included. */
export const EVENT_JOB_ATTEMPTS = 3;

/** Data carried by a job on the events queue. The event row is the truth. */
export interface ProcessEventJobData {
  eventId: string;
  replayCount: number;
}

/**
 * Job id for one processing run of an event: `{eventId}_{replayCount}`.
 * BullMQ forbids colons in custom ids; a uuid and an integer never contain one.
 * A replay increments replayCount, so it gets a fresh id.
 */
export function eventJobId(eventId: string, replayCount: number): string {
  return `${eventId}_${replayCount}`;
}

/** Name given to every job parked on the events-dlq queue (no consumer). */
export const DEAD_EVENT_JOB = 'dead-event';

/** Data of a job on events-dlq. Its id is the events job id. */
export interface DeadEventJobData {
  eventId: string;
  replayCount: number;
  reason: 'MAX_ATTEMPTS' | 'UNRECOVERABLE';
  errorMessage: string;
}

/** Job schedulers and job names on the maintenance queue. */
export const SWEEPER_SCHEDULER_ID = 'sweep-pending';
export const SWEEP_PENDING_JOB = 'sweep-pending';
/** docs/SPEC.md: every 30 s, re-add PENDING events older than 30 s. */
export const SWEEP_INTERVAL_MS = 30_000;
export const SWEEP_MIN_AGE_SECONDS = 30;
/** Most events re-added by one sweep. */
export const SWEEP_BATCH_SIZE = 500;

export const DEMO_CLEANUP_SCHEDULER_ID = 'demo-cleanup';
export const DEMO_CLEANUP_JOB = 'demo-cleanup';
/** Daily at 03:00 UTC (six-field cron, seconds first). */
export const DEMO_CLEANUP_PATTERN = '0 0 3 * * *';
export const DEMO_RETENTION_HOURS = 24;
