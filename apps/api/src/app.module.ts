import { Module } from '@nestjs/common';
import { CommonModule } from './common/common.module';
import { LoggingModule } from './common/logging.module';
import { ConfigModule } from './config/config.module';
import { PublicConfigController } from './config/public-config.controller';
import { EventsModule } from './events/events.module';
import { HealthModule } from './health/health.module';
import { MetricsModule } from './metrics/metrics.module';
import { SimulateModule } from './simulate/simulate.module';
import { StatsModule } from './stats/stats.module';
import { StreamModule } from './stream/stream.module';
import { WebhooksModule } from './webhooks/webhooks.module';

/** Root module of the HTTP server (src/main.ts). */
@Module({
  imports: [
    ConfigModule,
    LoggingModule.forRoot('eventflow-api'),
    CommonModule,
    MetricsModule,
    HealthModule,
    WebhooksModule,
    EventsModule,
    StatsModule,
    StreamModule,
    SimulateModule,
  ],
  controllers: [PublicConfigController],
})
export class AppModule {}
