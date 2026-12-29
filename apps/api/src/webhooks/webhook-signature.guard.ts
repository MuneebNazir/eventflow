import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { isWebhookSource } from '@eventflow/shared';
import { AppConfig } from '../config/app-config.service';
import { verifySignature } from './webhook-signature';

/**
 * Verifies POST /webhooks/:source before the handler runs.
 * Unknown source: 404. Bad, missing or stale signature: 401, always with the
 * same body, so a caller cannot tell which check failed.
 *
 * The body is the raw Buffer left by the raw parser on /webhooks (see
 * src/app.setup.ts), so the HMAC covers the exact bytes received.
 */
@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  constructor(private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const source = req.params.source;
    if (typeof source !== 'string' || !isWebhookSource(source)) {
      throw new NotFoundException('Unknown webhook source');
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const valid = verifySignature({
      secret: this.config.webhookSecret(source),
      rawBody,
      signatureHeader: req.header('x-signature'),
      timestampHeader: req.header('x-timestamp'),
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    if (!valid) {
      throw new UnauthorizedException('Invalid signature');
    }
    return true;
  }
}
