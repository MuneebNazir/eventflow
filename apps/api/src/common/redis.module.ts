import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  OnApplicationShutdown,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { AppConfig } from '../config/app-config.service';

/** Injection token for the shared ioredis client (commands and PUBLISH). */
export const REDIS = Symbol('REDIS');

@Injectable()
class RedisCloser implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit();
    new Logger('RedisModule').log('Redis connection closed');
  }
}

/**
 * One ioredis connection per process for idempotency keys and pub/sub
 * publishing. BullMQ opens its own connections (src/queue). A subscriber
 * needs a dedicated connection and is not created here.
 */
@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [AppConfig],
      useFactory: (config: AppConfig) =>
        new Redis(config.redisUrl, {
          connectionName: 'eventflow',
          // Fail a command after a few reconnect attempts instead of the
          // default 20, so a Redis outage surfaces as a 500 quickly.
          maxRetriesPerRequest: 3,
        }),
    },
    RedisCloser,
  ],
  exports: [REDIS],
})
export class RedisModule {}
