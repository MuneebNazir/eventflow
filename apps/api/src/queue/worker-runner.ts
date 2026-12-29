import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Worker, type Job, type Queue } from 'bullmq';
import { AppConfig } from '../config/app-config.service';
import { WorkerMetricsService } from '../metrics/worker-metrics.service';
import { EventProcessor } from './event-processor';
import { MaintenanceService } from './maintenance.service';
import {
  EVENTS_QUEUE,
  MAINTENANCE_QUEUE,
  type ProcessEventJobData,
} from './queue.constants';

/**
 * Owns the BullMQ workers of the worker process. They are created by start()
 * rather than by Nest decorators so shutdown happens in a fixed, logged order
 * (see stop() and src/worker.ts).
 */
@Injectable()
export class WorkerRunner {
  private readonly logger = new Logger(WorkerRunner.name);
  private eventsWorker: Worker<ProcessEventJobData> | null = null;
  private maintenanceWorker: Worker | null = null;
  private activeJobs = 0;

  constructor(
    private readonly config: AppConfig,
    private readonly processor: EventProcessor,
    private readonly maintenance: MaintenanceService,
    private readonly metrics: WorkerMetricsService,
    @InjectQueue(EVENTS_QUEUE) private readonly eventsQueue: Queue,
  ) {}

  async start(): Promise<void> {
    const connection = { url: this.config.redisUrl };
    this.metrics.setQueueDepthReader(() =>
      this.eventsQueue.getJobCounts('waiting', 'active', 'delayed', 'failed'),
    );

    this.eventsWorker = new Worker<ProcessEventJobData>(
      EVENTS_QUEUE,
      (job) => this.track(() => this.processor.process(job)),
      { connection, concurrency: this.config.workerConcurrency },
    );
    this.maintenanceWorker = new Worker(
      MAINTENANCE_QUEUE,
      (job: Job) => this.track(() => this.maintenance.process(job)),
      { connection, concurrency: 1 },
    );
    for (const worker of [this.eventsWorker, this.maintenanceWorker]) {
      // Without an error listener a worker can stop processing on an error.
      worker.on('error', (error) =>
        this.logger.error({ err: error, queue: worker.name }, 'worker error'),
      );
    }
    this.maintenanceWorker.on('failed', (job, error) =>
      this.logger.error(
        { err: error, jobName: job?.name },
        'maintenance job failed',
      ),
    );
    await Promise.all([
      this.eventsWorker.waitUntilReady(),
      this.maintenanceWorker.waitUntilReady(),
    ]);
    await this.maintenance.ensureSchedulers();
    this.logger.log(
      { concurrency: this.config.workerConcurrency },
      'workers started',
    );
  }

  /**
   * Stops taking jobs and waits for the active ones to finish
   * (`Worker.close()` without force does both: it stops fetching at once and
   * resolves when the jobs in progress are done). Logs each step.
   */
  async stop(): Promise<void> {
    const workers = [this.eventsWorker, this.maintenanceWorker].filter(
      (worker): worker is Worker => worker !== null,
    );
    if (workers.length === 0) return;
    this.eventsWorker = null;
    this.maintenanceWorker = null;
    const closing = Promise.all(workers.map((worker) => worker.close()));
    this.logger.log(
      { activeJobs: this.activeJobs },
      'stopped taking new jobs, waiting for active jobs to finish',
    );
    await closing;
    this.logger.log('active jobs finished, BullMQ workers closed');
  }

  /** Runs a processor and keeps count of the jobs in progress. */
  private async track<T>(run: () => Promise<T>): Promise<T> {
    this.activeJobs += 1;
    try {
      return await run();
    } finally {
      this.activeJobs -= 1;
    }
  }
}
