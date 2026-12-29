import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import {
  successRate,
  type StatsResponse,
  type StatsWindow,
} from '@eventflow/shared';
import { PrismaService } from '../common/prisma.service';
import { EVENTS_QUEUE } from '../queue/queue.constants';

/** Postgres interval for each accepted window. */
const WINDOW_INTERVALS: Record<StatsWindow, string> = {
  '1h': '1 hour',
  '24h': '24 hours',
  '7d': '7 days',
};

interface CountsRow {
  total: number;
  succeeded: number;
  dead: number;
  dlqCount: number;
  p95LatencyMs: number | null;
}

/**
 * GET /api/stats and the stream's `stats` message. One SQL statement for the
 * counts and the p95, one Redis round trip for the queue.
 */
@Injectable()
export class StatsService {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(EVENTS_QUEUE) private readonly eventsQueue: Queue,
  ) {}

  async compute(window: StatsWindow): Promise<StatsResponse> {
    const [rows, queue] = await Promise.all([
      this.prisma.$queryRawUnsafe<CountsRow[]>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status = 'SUCCEEDED')::int AS succeeded,
                count(*) FILTER (WHERE status = 'DEAD')::int AS dead,
                percentile_disc(0.95) WITHIN GROUP (ORDER BY latency_ms)
                  FILTER (WHERE status = 'SUCCEEDED') AS "p95LatencyMs",
                (SELECT count(*)::int FROM events WHERE status = 'DEAD')
                  AS "dlqCount"
           FROM events
          WHERE received_at >= now() - $1::interval`,
        WINDOW_INTERVALS[window],
      ),
      this.eventsQueue.getJobCounts('waiting', 'active', 'delayed'),
    ]);
    const counts = rows[0] as CountsRow;
    return {
      total: counts.total,
      succeeded: counts.succeeded,
      dead: counts.dead,
      successRate: successRate(counts.succeeded, counts.dead),
      queue: {
        waiting: queue.waiting ?? 0,
        active: queue.active ?? 0,
        delayed: queue.delayed ?? 0,
      },
      dlqCount: counts.dlqCount,
      p95LatencyMs:
        counts.p95LatencyMs === null ? null : Number(counts.p95LatencyMs),
    };
  }
}
