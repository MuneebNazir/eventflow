import {
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { ReplayResponse } from '@eventflow/shared';
import {
  ActionAccessGuard,
  ProtectedRoute,
} from '../common/action-access.guard';
import { ReplayService } from './replay.service';

@Controller('api/events')
export class EventsController {
  constructor(private readonly replayService: ReplayService) {}

  /**
   * POST /api/events/:id/replay. 202 when the event was DEAD and is queued
   * again, 409 when it is in any other state, 404 when it does not exist.
   * Rate-limited in demo mode, admin token otherwise.
   */
  @Post(':id/replay')
  @HttpCode(HttpStatus.ACCEPTED)
  @ProtectedRoute('replay')
  @UseGuards(ActionAccessGuard)
  replay(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ReplayResponse> {
    return this.replayService.replay(id);
  }
}
