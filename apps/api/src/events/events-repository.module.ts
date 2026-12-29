import { Module } from '@nestjs/common';
import { EventsRepository } from './events.repository';

/** EventsRepository for the API (replay) and the worker (processing). */
@Module({
  providers: [EventsRepository],
  exports: [EventsRepository],
})
export class EventsRepositoryModule {}
