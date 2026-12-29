import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AppConfig } from '../config/app-config.service';
import { EVENTS_DLQ, EVENTS_QUEUE } from './queue.constants';
import { EventsQueueProducer } from './events-queue.producer';

/**
 * BullMQ wiring. BullMQ opens its own ioredis connections from REDIS_URL
 * (including the db index in the URL). This module holds the producer side
 * (events and events-dlq), used by the API and the worker. The processors
 * live in WorkerQueueModule, which only the worker process imports.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        connection: { url: config.redisUrl },
      }),
    }),
    BullModule.registerQueue({ name: EVENTS_QUEUE }, { name: EVENTS_DLQ }),
  ],
  providers: [EventsQueueProducer],
  exports: [EventsQueueProducer, BullModule],
})
export class QueueModule {}
