import { Module } from '@nestjs/common';
import { ActionAccessGuard } from '../common/action-access.guard';
import { QueueModule } from '../queue/queue.module';
import { EventsController } from './events.controller';
import { EventsQueryService } from './events-query.service';
import { EventsRepositoryModule } from './events-repository.module';
import { ReplayService } from './replay.service';

/** Dashboard API for events: list, detail (session 4) and replay. */
@Module({
  imports: [QueueModule, EventsRepositoryModule],
  controllers: [EventsController],
  providers: [ReplayService, EventsQueryService, ActionAccessGuard],
})
export class EventsModule {}
