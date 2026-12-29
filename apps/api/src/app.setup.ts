import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { Logger } from 'nestjs-pino';
import { AppConfig } from './config/app-config.service';
import { MetricsService } from './metrics/metrics.service';
import { webhookMetricsMiddleware } from './metrics/webhook-metrics.middleware';

/** Largest accepted request body (docs/SPEC.md: 413 above 256 KB). */
export const BODY_LIMIT = '256kb';

/**
 * Body parsing for POST /webhooks/:source: keep the exact bytes as a Buffer
 * (req.body) so the HMAC is computed over what was sent. Any content type is
 * accepted, compressed bodies are refused (415) because the signature covers
 * the bytes on the wire, and parser errors (413, 415, aborted) are answered
 * here as JSON in Nest's error shape.
 */
function rawWebhookBody() {
  const parse = express.raw({
    type: () => true,
    limit: BODY_LIMIT,
    inflate: false,
  });
  return (req: Request, res: Response, next: NextFunction): void => {
    parse(req, res, (error?: unknown) => {
      if (!error) return next();
      const status =
        typeof error === 'object' && error !== null && 'status' in error
          ? Number(error.status)
          : 400;
      const message = status === 413 ? 'Payload Too Large' : 'Bad Request';
      res.status(status).json({ statusCode: status, message });
    });
  };
}

/**
 * HTTP setup shared by src/main.ts and the tests, so both run the same
 * pipeline. Call before app.init() / app.listen(). The app must be created
 * with `{ bodyParser: false, bufferLogs: true }`.
 */
export function configureApp(app: INestApplication): void {
  const expressApp = app as NestExpressApplication;
  expressApp.useLogger(app.get(Logger));
  expressApp.flushLogs();

  // Order matters: metrics first (it also times parser rejections), then the
  // raw parser for webhooks, then JSON for every other route.
  expressApp.use(
    '/webhooks',
    webhookMetricsMiddleware(app.get(MetricsService)),
  );
  expressApp.use('/webhooks', rawWebhookBody());
  expressApp.useBodyParser('json', { limit: BODY_LIMIT });

  // The dashboard calls the API from WEB_ORIGIN: reads, the event stream,
  // simulate and replay. It never sends credentials or the admin token.
  expressApp.enableCors({
    origin: app.get(AppConfig).webOrigin,
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type'],
    exposedHeaders: ['Retry-After', 'X-Request-Id'],
    maxAge: 600,
  });
}
