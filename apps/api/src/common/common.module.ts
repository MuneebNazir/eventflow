import { Global, Module } from '@nestjs/common';
import { EventUpdatesPublisher } from './event-updates.publisher';
import { PrismaModule } from './prisma.module';
import { RedisModule } from './redis.module';

/** Infrastructure shared by the API and the worker: Postgres, Redis, pub/sub. */
@Global()
@Module({
  imports: [PrismaModule, RedisModule],
  providers: [EventUpdatesPublisher],
  exports: [PrismaModule, RedisModule, EventUpdatesPublisher],
})
export class CommonModule {}
