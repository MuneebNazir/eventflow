import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AppConfig } from '../config/app-config.service';
import { EVENTS_QUEUE } from './queue.constants';
import { EventsQueueProducer } from './events-queue.producer';

/**
 * BullMQ wiring. BullMQ opens its own ioredis connections from REDIS_URL
 * (including the db index in the URL). Only the producer side exists so far:
 * no processor is registered, so added jobs stay in `waiting`.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        connection: { url: config.redisUrl },
      }),
    }),
    BullModule.registerQueue({ name: EVENTS_QUEUE }),
  ],
  providers: [EventsQueueProducer],
  exports: [EventsQueueProducer, BullModule],
})
export class QueueModule {}
