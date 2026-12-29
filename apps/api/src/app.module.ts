import { Module } from '@nestjs/common';
import { CommonModule } from './common/common.module';
import { LoggingModule } from './common/logging.module';
import { ConfigModule } from './config/config.module';
import { EventsModule } from './events/events.module';
import { HealthModule } from './health/health.module';
import { MetricsModule } from './metrics/metrics.module';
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
  ],
})
export class AppModule {}
