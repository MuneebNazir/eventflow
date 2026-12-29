import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import {
  DEFAULT_STATS_WINDOW,
  STATS_WINDOWS,
  type StatsResponse,
  type StatsWindow,
} from '@eventflow/shared';
import { StatsService } from './stats.service';

function isStatsWindow(value: string): value is StatsWindow {
  return (STATS_WINDOWS as readonly string[]).includes(value);
}

@Controller('api/stats')
export class StatsController {
  constructor(private readonly stats: StatsService) {}

  /** GET /api/stats?window=24h (also 1h and 7d). Public. */
  @Get()
  get(@Query('window') window?: string): Promise<StatsResponse> {
    const value = window || DEFAULT_STATS_WINDOW;
    if (!isStatsWindow(value)) {
      throw new BadRequestException(
        `window must be one of ${STATS_WINDOWS.join(', ')}`,
      );
    }
    return this.stats.compute(value);
  }
}
