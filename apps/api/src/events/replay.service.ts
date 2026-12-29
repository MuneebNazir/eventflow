import { InjectQueue } from '@nestjs/bullmq';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { ReplayResponse } from '@eventflow/shared';
import { EventUpdatesPublisher } from '../common/event-updates.publisher';
import { EventsQueueProducer } from '../queue/events-queue.producer';
import { EVENTS_DLQ, eventJobId } from '../queue/queue.constants';
import { EventsRepository } from './events.repository';

/**
 * Replay of a DEAD event (docs/SPEC.md, DASHBOARD API): conditional update
 * DEAD -> PENDING with replay_count + 1 and attempt_count 0, stamp
 * dead_letters.replayed_at, remove the job from events-dlq, enqueue under the
 * new job id, publish.
 */
@Injectable()
export class ReplayService {
  private readonly logger = new Logger(ReplayService.name);

  constructor(
    private readonly events: EventsRepository,
    private readonly producer: EventsQueueProducer,
    private readonly publisher: EventUpdatesPublisher,
    @InjectQueue(EVENTS_DLQ) private readonly dlq: Queue,
  ) {}

  async replay(eventId: string): Promise<ReplayResponse> {
    const replayed = await this.events.replay(eventId);
    if (!replayed) {
      if (!(await this.events.exists(eventId))) {
        throw new NotFoundException('Event not found');
      }
      throw new ConflictException('Only a DEAD event can be replayed');
    }
    const { snapshot, previousReplayCount } = replayed;
    const context = { eventId, replayCount: snapshot.replayCount };

    // From here the row is PENDING, so a failure below is repaired by the
    // sweeper (it re-adds PENDING events older than 30 s, and received_at is
    // old). The replay itself has happened, so the answer stays 202.
    try {
      await this.dlq.remove(eventJobId(eventId, previousReplayCount));
    } catch (error) {
      this.logger.warn(
        { ...context, err: error },
        'removing the events-dlq job failed',
      );
    }
    try {
      await this.producer.enqueue(eventId, snapshot.replayCount);
    } catch (error) {
      this.logger.error(
        { ...context, err: error },
        'enqueue after replay failed, left for the sweeper',
      );
    }
    try {
      await this.publisher.publish(snapshot);
    } catch (error) {
      this.logger.warn(
        { ...context, err: error },
        'publishing the update failed',
      );
    }
    this.logger.log(context, 'event replayed');
    return {
      eventId,
      status: 'PENDING',
      replayCount: snapshot.replayCount,
    };
  }
}
