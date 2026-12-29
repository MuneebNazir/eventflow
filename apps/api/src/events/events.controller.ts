import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  eventListQuerySchema,
  type EventDetail,
  type EventListResponse,
  type ReplayResponse,
} from '@eventflow/shared';
import {
  ActionAccessGuard,
  ProtectedRoute,
} from '../common/action-access.guard';
import { EventsQueryService, InvalidCursorError } from './events-query.service';
import { ReplayService } from './replay.service';

@Controller('api/events')
export class EventsController {
  constructor(
    private readonly replayService: ReplayService,
    private readonly query: EventsQueryService,
  ) {}

  /**
   * GET /api/events?status=&source=&q=&cursor=&limit=. Newest first, keyset
   * pagination through `nextCursor`. 400 for an unknown status or source, a
   * limit outside 1-100 or a cursor this endpoint did not issue.
   */
  @Get()
  async list(
    @Query() raw: Record<string, unknown>,
  ): Promise<EventListResponse> {
    const parsed = eventListQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map(
          (issue) => `${issue.path.join('.') || 'query'}: ${issue.message}`,
        ),
      );
    }
    try {
      return await this.query.list(parsed.data);
    } catch (error) {
      if (error instanceof InvalidCursorError) {
        throw new BadRequestException('cursor: invalid');
      }
      throw error;
    }
  }

  /** GET /api/events/:id: full payload and result, attempts, dead letter. */
  @Get(':id')
  detail(@Param('id', new ParseUUIDPipe()) id: string): Promise<EventDetail> {
    return this.query.detail(id);
  }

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
