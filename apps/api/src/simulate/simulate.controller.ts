import {
  BadRequestException,
  Body,
  Controller,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  simulateRequestSchema,
  type SimulateResponse,
} from '@eventflow/shared';
import {
  ActionAccessGuard,
  ProtectedRoute,
} from '../common/action-access.guard';
import { DailyCapExceededException, SimulateService } from './simulate.service';

@Controller('api/simulate')
export class SimulateController {
  constructor(private readonly simulate: SimulateService) {}

  /**
   * POST /api/simulate with `{scenario: valid | duplicate | downstream_failure}`
   * and nothing else. Answers with the status of the first delivery to
   * POST /webhooks/demo (202 for a new event) and every delivery in the body.
   * Demo mode: 10 per minute per IP and SIMULATE_DAILY_CAP per day in total
   * (429). Otherwise the admin token.
   */
  @Post()
  @ProtectedRoute('simulate')
  @UseGuards(ActionAccessGuard)
  async run(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SimulateResponse> {
    const parsed = simulateRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        'Body must be {"scenario": "valid" | "duplicate" | "downstream_failure"}',
      );
    }
    try {
      const requestId = res.getHeader('X-Request-Id');
      const result = await this.simulate.run(
        parsed.data.scenario,
        typeof requestId === 'string' ? requestId : undefined,
      );
      res.status(result.httpStatus);
      return result.body;
    } catch (error) {
      if (error instanceof DailyCapExceededException) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
      }
      throw error;
    }
  }
}
