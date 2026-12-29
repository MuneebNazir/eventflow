import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { EventsRepositoryModule } from '../events/events-repository.module';
import { WorkerMetricsServer } from '../metrics/worker-metrics.server';
import { WorkerMetricsService } from '../metrics/worker-metrics.service';
import { N8nModule } from '../n8n/n8n.module';
import { EventProcessor } from './event-processor';
import { MaintenanceService } from './maintenance.service';
import { MAINTENANCE_QUEUE } from './queue.constants';
import { QueueModule } from './queue.module';
import { WorkerRunner } from './worker-runner';

/** Everything the worker process runs: processors, schedulers, metrics. */
@Module({
  imports: [
    QueueModule,
    BullModule.registerQueue({ name: MAINTENANCE_QUEUE }),
    EventsRepositoryModule,
    N8nModule,
  ],
  providers: [
    EventProcessor,
    MaintenanceService,
    WorkerRunner,
    WorkerMetricsService,
    WorkerMetricsServer,
  ],
  exports: [WorkerRunner, WorkerMetricsServer, WorkerMetricsService],
})
export class WorkerQueueModule {}
