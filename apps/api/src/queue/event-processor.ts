import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError, type Job, type Queue } from 'bullmq';
import type { EnrichRequest } from '@eventflow/shared';
import { AppConfig } from '../config/app-config.service';
import {
  EventUpdatesPublisher,
  type EventSnapshot,
} from '../common/event-updates.publisher';
import {
  EventsRepository,
  type DeadReason,
  type EventForProcessing,
  type FailureRecord,
} from '../events/events.repository';
import {
  WorkerMetricsService,
  type JobOutcome,
} from '../metrics/worker-metrics.service';
import { N8nClient } from '../n8n/n8n.client';
import { N8nCallError } from '../n8n/n8n.errors';
import {
  DEAD_EVENT_JOB,
  EVENT_JOB_ATTEMPTS,
  EVENTS_DLQ,
  eventJobId,
  type DeadEventJobData,
  type ProcessEventJobData,
} from './queue.constants';

/** What a job returned; kept by BullMQ as the job's return value. */
export type ProcessOutcome =
  { outcome: 'succeeded' } | { outcome: 'skipped'; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The payload as sent to n8n: `_simulate` is removed unless DEMO_MODE. */
export function payloadForN8n(payload: unknown, demoMode: boolean): unknown {
  if (demoMode || !isRecord(payload) || !('_simulate' in payload)) {
    return payload;
  }
  const { _simulate: _removed, ...rest } = payload;
  return rest;
}

/**
 * Processor of the events queue (docs/SPEC.md, WORKER). One call is one
 * attempt of one job. BullMQ retries a thrown error with exponential backoff
 * until the job's attempts are used up; an UnrecoverableError skips the rest.
 *
 * Attempt numbering: inside the processor `job.attemptsMade` is the number of
 * attempts that already failed, so it is 0 on the first run and the current
 * attempt is `attemptsMade + 1` (checked in test/bullmq-semantics.spec.ts).
 */
@Injectable()
export class EventProcessor {
  private readonly logger = new Logger(EventProcessor.name);

  constructor(
    private readonly config: AppConfig,
    private readonly events: EventsRepository,
    private readonly n8n: N8nClient,
    private readonly publisher: EventUpdatesPublisher,
    private readonly metrics: WorkerMetricsService,
    @InjectQueue(EVENTS_DLQ)
    private readonly dlq: Queue<DeadEventJobData>,
  ) {}

  async process(job: Job<ProcessEventJobData>): Promise<ProcessOutcome> {
    const { eventId, replayCount } = job.data;
    const attemptNo = job.attemptsMade + 1;
    const maxAttempts = job.opts.attempts ?? EVENT_JOB_ATTEMPTS;
    const context = { eventId, jobId: job.id, replayCount, attempt: attemptNo };
    const startedAt = new Date();
    const started = process.hrtime.bigint();
    const elapsedMs = () =>
      Math.round(Number(process.hrtime.bigint() - started) / 1e6);

    const event = await this.events.findForProcessing(eventId);
    if (!event) return this.skip(context, 'event not found');
    if (event.status === 'SUCCEEDED') {
      return this.skip(context, 'event already SUCCEEDED');
    }
    if (event.replayCount !== replayCount) {
      return this.skip(context, `event is on replay ${event.replayCount}`);
    }

    const processing = await this.events.markProcessing(
      eventId,
      replayCount,
      attemptNo,
    );
    if (!processing) {
      return this.skip(context, `event is ${event.status}`);
    }
    await this.publish(processing);
    this.logger.log(context, 'processing event');

    const request: EnrichRequest = {
      eventId,
      source: event.source,
      eventType: event.eventType,
      payload: payloadForN8n(event.payload, this.config.demoMode),
      attempt: attemptNo,
      replayCount,
    };

    let response;
    try {
      response = await this.n8n.enrich(request);
    } catch (error) {
      const failure: FailureRecord = {
        replayNo: replayCount,
        attemptNo,
        httpStatus: error instanceof N8nCallError ? error.httpStatus : null,
        durationMs: elapsedMs(),
        startedAt,
        errorMessage: error instanceof Error ? error.message : String(error),
        errorStack: error instanceof Error ? (error.stack ?? null) : null,
      };
      const retryable = !(error instanceof N8nCallError) || error.retryable;
      if (!retryable || attemptNo >= maxAttempts) {
        const reason: DeadReason = retryable ? 'MAX_ATTEMPTS' : 'UNRECOVERABLE';
        await this.dead(event, failure, reason, started);
        // The DEAD row and the dead letter are written; stop BullMQ from
        // retrying in every case (it would only skip the DEAD event anyway).
        throw new UnrecoverableError(failure.errorMessage);
      }
      const snapshot = await this.events.markRetrying(eventId, failure);
      await this.publish(snapshot);
      this.record('retried', started);
      this.logger.warn(
        { ...context, httpStatus: failure.httpStatus, err: error },
        `attempt ${attemptNo} of ${maxAttempts} failed, will retry`,
      );
      throw error;
    }

    const snapshot = await this.events.markSucceeded(event, response.result, {
      replayNo: replayCount,
      attemptNo,
      httpStatus: response.httpStatus,
      durationMs: elapsedMs(),
      startedAt,
    });
    await this.publish(snapshot);
    this.record('succeeded', started);
    this.logger.log(
      {
        ...context,
        latencyMs: snapshot.latencyMs,
        tier: response.result.tier,
        scoredBy: response.result.scoredBy,
      },
      'event succeeded',
    );
    return { outcome: 'succeeded' };
  }

  /**
   * Final failure, inside the processor: DEAD, the attempt row and the
   * dead_letters row in one transaction, then the job on events-dlq.
   */
  private async dead(
    event: EventForProcessing,
    failure: FailureRecord,
    reason: DeadReason,
    started: bigint,
  ): Promise<void> {
    const snapshot = await this.events.markDead(event.id, failure, reason);
    this.record('dead', started);
    const jobId = eventJobId(event.id, failure.replayNo);
    try {
      await this.dlq.add(
        DEAD_EVENT_JOB,
        {
          eventId: event.id,
          replayCount: failure.replayNo,
          reason,
          errorMessage: failure.errorMessage,
        },
        { jobId },
      );
    } catch (error) {
      // The row is DEAD with its dead letter; replay works without the job.
      this.logger.error(
        { err: error, eventId: event.id, jobId },
        'adding the job to events-dlq failed',
      );
    }
    await this.publish(snapshot);
    this.logger.error(
      {
        eventId: event.id,
        jobId,
        attempt: failure.attemptNo,
        reason,
        httpStatus: failure.httpStatus,
        error: failure.errorMessage,
      },
      'event is DEAD',
    );
  }

  private skip(
    context: Record<string, unknown>,
    reason: string,
  ): ProcessOutcome {
    this.logger.log({ ...context, reason }, 'job skipped');
    return { outcome: 'skipped', reason };
  }

  private record(outcome: JobOutcome, started: bigint): void {
    this.metrics.recordJob(
      outcome,
      Number(process.hrtime.bigint() - started) / 1e9,
    );
  }

  /** Live updates are best effort; the row is the truth. */
  private async publish(snapshot: EventSnapshot): Promise<void> {
    try {
      await this.publisher.publish(snapshot);
    } catch (error) {
      this.logger.warn(
        { err: error, eventId: snapshot.id },
        'publishing the update failed',
      );
    }
  }
}
