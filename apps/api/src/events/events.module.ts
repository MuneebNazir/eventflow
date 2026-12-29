import { Module } from '@nestjs/common';
import { ActionAccessGuard } from '../common/action-access.guard';
import { QueueModule } from '../queue/queue.module';
import { EventsController } from './events.controller';
import { EventsRepositoryModule } from './events-repository.module';
import { ReplayService } from './replay.service';

/** Dashboard API for events. Session 3: replay. */
@Module({
  imports: [QueueModule, EventsRepositoryModule],
  controllers: [EventsController],
  providers: [ReplayService, ActionAccessGuard],
})
export class EventsModule {}
