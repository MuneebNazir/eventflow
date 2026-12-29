import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { Logger } from 'nestjs-pino';
import { WorkerMetricsService } from '../src/metrics/worker-metrics.service';
import { MaintenanceService } from '../src/queue/maintenance.service';
import {
  EVENTS_DLQ,
  EVENTS_QUEUE,
  MAINTENANCE_QUEUE,
} from '../src/queue/queue.constants';
import { WorkerRunner } from '../src/queue/worker-runner';
import { WorkerModule } from '../src/worker.module';

export interface TestWorker {
  app: INestApplicationContext;
  runner: WorkerRunner;
  metrics: WorkerMetricsService;
  maintenance: MaintenanceService;
  eventsQueue: Queue;
  dlq: Queue;
  maintenanceQueue: Queue;
}

/**
 * Boots the real WorkerModule (same as src/worker.ts, without the metrics
 * HTTP server and without signal handlers). Call `runner.start()` to begin
 * processing.
 */
export async function createTestWorker(): Promise<TestWorker> {
  const moduleRef = await Test.createTestingModule({
    imports: [WorkerModule],
  }).compile();
  // The pino logger honours LOG_LEVEL (silent in tests unless TEST_LOG_LEVEL).
  moduleRef.useLogger(moduleRef.get(Logger));
  const app = await moduleRef.init();
  return {
    app,
    runner: app.get(WorkerRunner),
    metrics: app.get(WorkerMetricsService),
    maintenance: app.get(MaintenanceService),
    eventsQueue: app.get<Queue>(getQueueToken(EVENTS_QUEUE)),
    dlq: app.get<Queue>(getQueueToken(EVENTS_DLQ)),
    maintenanceQueue: app.get<Queue>(getQueueToken(MAINTENANCE_QUEUE)),
  };
}

export { sleep, waitFor } from './wait';
