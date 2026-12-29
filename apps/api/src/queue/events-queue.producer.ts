import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { AppConfig } from '../config/app-config.service';
import {
  EVENT_JOB_ATTEMPTS,
  EVENTS_QUEUE,
  PROCESS_EVENT_JOB,
  eventJobId,
  type ProcessEventJobData,
} from './queue.constants';

/** Adds processing jobs to the events queue. */
@Injectable()
export class EventsQueueProducer {
  constructor(
    @InjectQueue(EVENTS_QUEUE)
    private readonly queue: Queue<ProcessEventJobData>,
    private readonly config: AppConfig,
  ) {}

  /**
   * Adds the job `{eventId}_{replayCount}`. If a job with that id already
   * exists, BullMQ ignores the add, so calling this twice is safe.
   */
  async enqueue(eventId: string, replayCount: number): Promise<void> {
    await this.queue.add(
      PROCESS_EVENT_JOB,
      { eventId, replayCount },
      {
        jobId: eventJobId(eventId, replayCount),
        attempts: EVENT_JOB_ATTEMPTS,
        backoff: { type: 'exponential', delay: this.config.backoffBaseMs },
      },
    );
  }
}
