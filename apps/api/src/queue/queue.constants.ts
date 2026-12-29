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
