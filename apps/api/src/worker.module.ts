import { Module } from '@nestjs/common';
import { CommonModule } from './common/common.module';
import { LoggingModule } from './common/logging.module';
import { ConfigModule } from './config/config.module';
import { WorkerQueueModule } from './queue/worker-queue.module';

/**
 * Root module of the worker process (src/worker.ts). No HTTP routes; the
 * metrics server on WORKER_METRICS_PORT is a plain node:http server.
 */
@Module({
  imports: [
    ConfigModule,
    LoggingModule.forRoot('eventflow-worker'),
    CommonModule,
    WorkerQueueModule,
  ],
})
export class WorkerModule {}
