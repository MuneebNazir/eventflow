import { Injectable } from '@nestjs/common';
import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from 'prom-client';

/** Final outcome of one processing attempt. */
export const JOB_OUTCOMES = ['succeeded', 'retried', 'dead'] as const;
export type JobOutcome = (typeof JOB_OUTCOMES)[number];

/** Job states of the events queue exported by eventflow_queue_depth. */
export const QUEUE_DEPTH_STATES = [
  'waiting',
  'active',
  'delayed',
  'failed',
] as const;
export type QueueDepthState = (typeof QUEUE_DEPTH_STATES)[number];

export type QueueDepthReader = () => Promise<
  Partial<Record<QueueDepthState, number>>
>;

/**
 * Prometheus metrics of the worker process, served on WORKER_METRICS_PORT by
 * WorkerMetricsServer. Own registry, like the API's MetricsService.
 */
@Injectable()
export class WorkerMetricsService {
  readonly registry = new Registry();
  private readQueueDepth: QueueDepthReader | null = null;

  private readonly jobs = new Counter({
    name: 'eventflow_jobs_total',
    help: 'Processing attempts of the events queue, by outcome (succeeded, retried, dead).',
    labelNames: ['outcome'] as const,
    registers: [this.registry],
  });

  private readonly jobDuration = new Histogram({
    name: 'eventflow_job_duration_seconds',
    help: 'Duration of one processing attempt, from job start to the final database write, by outcome.',
    labelNames: ['outcome'] as const,
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 15, 30],
    registers: [this.registry],
  });

  private readonly deadLetters = new Counter({
    name: 'eventflow_dead_letters_total',
    help: 'Events moved to DEAD (one dead_letters row each).',
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry });
    for (const outcome of JOB_OUTCOMES) this.jobs.inc({ outcome }, 0);
    // Read on every scrape, so the value is never stale.
    const readDepth = () => this.readQueueDepth?.() ?? Promise.resolve(null);
    new Gauge({
      name: 'eventflow_queue_depth',
      help: 'Jobs in the events queue, by state. Read from Redis on every scrape.',
      labelNames: ['state'] as const,
      registers: [this.registry],
      async collect() {
        const counts = await readDepth();
        if (!counts) return;
        for (const state of QUEUE_DEPTH_STATES) {
          this.set({ state }, counts[state] ?? 0);
        }
      },
    });
  }

  /** Called by the worker once its queue exists. */
  setQueueDepthReader(reader: QueueDepthReader): void {
    this.readQueueDepth = reader;
  }

  recordJob(outcome: JobOutcome, durationSeconds: number): void {
    this.jobs.inc({ outcome });
    this.jobDuration.observe({ outcome }, durationSeconds);
    if (outcome === 'dead') this.deadLetters.inc();
  }

  metrics(): Promise<string> {
    return this.registry.metrics();
  }
}
