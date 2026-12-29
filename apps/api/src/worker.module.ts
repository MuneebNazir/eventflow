import { Module } from '@nestjs/common';
import { CommonModule } from './common/common.module';
import { LoggingModule } from './common/logging.module';
import { ConfigModule } from './config/config.module';

/**
 * Root module of the worker process (src/worker.ts). It has no HTTP routes.
 * Queue processors and the metrics server are added in session 3.
 */
@Module({
  imports: [
    ConfigModule,
    LoggingModule.forRoot('eventflow-worker'),
    CommonModule,
  ],
})
export class WorkerModule {}
