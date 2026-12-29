import {
  BadRequestException,
  Controller,
  Headers,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import type { WebhookResponse, WebhookSource } from '@eventflow/shared';
import { IngestionService } from './ingestion.service';
import { WebhookSignatureGuard } from './webhook-signature.guard';

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Parses the raw body as UTF-8 JSON, or throws 400. */
function parseJson(rawBody: Buffer): unknown {
  try {
    return JSON.parse(utf8.decode(rawBody)) as unknown;
  } catch {
    throw new BadRequestException('Body is not valid JSON');
  }
}

@Controller('webhooks')
export class WebhooksController {
  constructor(
    private readonly ingestion: IngestionService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(WebhooksController.name);
  }

  /**
   * POST /webhooks/:source. The guard has already checked the source (404)
   * and the signature (401) against the raw bytes. 202 for a new event, 200
   * for a duplicate, 400 for invalid JSON, 413 above 256 KB (raw parser).
   */
  @Post(':source')
  @UseGuards(WebhookSignatureGuard)
  async receive(
    @Param('source') source: WebhookSource,
    @Headers('x-idempotency-key') idempotencyKeyHeader: string | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WebhookResponse> {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const payload = parseJson(rawBody);

    const result = await this.ingestion.ingest(
      { source, rawBody, payload, idempotencyKeyHeader },
      // From here on every log line of this request, including pino-http's
      // "request completed", carries the event id.
      (eventId) => this.logger.assign({ eventId }),
    );
    res.status(result.httpStatus);
    return result.response;
  }
}
