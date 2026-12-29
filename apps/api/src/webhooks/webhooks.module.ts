import { Module } from '@nestjs/common';
import { QueueModule } from '../queue/queue.module';
import { EventStore } from './event-store';
import { IngestionService } from './ingestion.service';
import { WebhookSignatureGuard } from './webhook-signature.guard';
import { WebhooksController } from './webhooks.controller';

@Module({
  imports: [QueueModule],
  controllers: [WebhooksController],
  providers: [EventStore, IngestionService, WebhookSignatureGuard],
})
export class WebhooksModule {}
