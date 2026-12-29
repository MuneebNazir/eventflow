import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { AppConfig } from '../config/app-config.service';
import { EventsRepository } from '../events/events.repository';
import { EventsQueueProducer } from './events-queue.producer';
import {
  DEMO_CLEANUP_JOB,
  DEMO_CLEANUP_PATTERN,
  DEMO_CLEANUP_SCHEDULER_ID,
  DEMO_RETENTION_HOURS,
  MAINTENANCE_QUEUE,
  SWEEP_BATCH_SIZE,
  SWEEP_INTERVAL_MS,
  SWEEP_MIN_AGE_SECONDS,
  SWEEP_PENDING_JOB,
  SWEEPER_SCHEDULER_ID,
} from './queue.constants';

export type MaintenanceResult =
  | { job: 'sweep-pending'; requeued: number }
  | { job: 'demo-cleanup'; deleted: number; skipped?: 'demo mode off' };

/**
 * Jobs of the maintenance queue: the sweeper and the daily demo cleanup.
 *
 * Both run from BullMQ job schedulers. A scheduler is stored in Redis under a
 * fixed id and `upsertJobScheduler` creates or updates it, so every worker
 * calling it at boot still leaves one scheduler, and each scheduled job is
 * taken by exactly one worker.
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);

  constructor(
    private readonly config: AppConfig,
    private readonly events: EventsRepository,
    private readonly producer: EventsQueueProducer,
    @InjectQueue(MAINTENANCE_QUEUE) private readonly queue: Queue,
  ) {}

  /** Creates or updates both schedulers. Safe to call from every worker. */
  async ensureSchedulers(): Promise<void> {
    await this.queue.upsertJobScheduler(
      SWEEPER_SCHEDULER_ID,
      { every: SWEEP_INTERVAL_MS },
      {
        name: SWEEP_PENDING_JOB,
        opts: { removeOnComplete: 100, removeOnFail: 100 },
      },
    );
    if (this.config.demoMode) {
      await this.queue.upsertJobScheduler(
        DEMO_CLEANUP_SCHEDULER_ID,
        { pattern: DEMO_CLEANUP_PATTERN, tz: 'UTC' },
        {
          name: DEMO_CLEANUP_JOB,
          opts: { removeOnComplete: 30, removeOnFail: 30 },
        },
      );
    } else {
      await this.queue.removeJobScheduler(DEMO_CLEANUP_SCHEDULER_ID);
    }
    this.logger.log(
      {
        sweeper: `every ${SWEEP_INTERVAL_MS / 1000}s`,
        demoCleanup: this.config.demoMode
          ? `${DEMO_CLEANUP_PATTERN} UTC`
          : 'off',
      },
      'maintenance schedulers in place',
    );
  }

  async process(job: Job): Promise<MaintenanceResult> {
    switch (job.name) {
      case SWEEP_PENDING_JOB:
        return { job: 'sweep-pending', requeued: await this.sweep() };
      case DEMO_CLEANUP_JOB:
        return this.cleanupDemo();
      default:
        throw new Error(`unknown maintenance job "${job.name}"`);
    }
  }

  /**
   * Re-adds PENDING events older than 30 s under their existing job id. An
   * event whose job is still in the queue is unaffected (BullMQ ignores an
   * add with an existing id); one whose enqueue failed at ingest or replay
   * gets its job now.
   */
  async sweep(): Promise<number> {
    const stale = await this.events.findStalePending(
      SWEEP_MIN_AGE_SECONDS,
      SWEEP_BATCH_SIZE,
    );
    for (const event of stale) {
      await this.producer.enqueue(event.id, event.replayCount);
    }
    if (stale.length > 0) {
      this.logger.log({ count: stale.length }, 're-added stale PENDING events');
    }
    return stale.length;
  }

  /** Deletes events older than 24 hours, only when DEMO_MODE is true. */
  async cleanupDemo(): Promise<MaintenanceResult> {
    if (!this.config.demoMode) {
      return { job: 'demo-cleanup', deleted: 0, skipped: 'demo mode off' };
    }
    const deleted = await this.events.deleteOlderThan(DEMO_RETENTION_HOURS);
    this.logger.log({ deleted }, 'demo cleanup deleted old events');
    return { job: 'demo-cleanup', deleted };
  }
}
