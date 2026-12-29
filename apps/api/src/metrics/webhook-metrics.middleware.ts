import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { isWebhookSource } from '@eventflow/shared';
import type { MetricsService, WebhookOutcome } from './metrics.service';

function outcomeFor(statusCode: number): WebhookOutcome | null {
  if (statusCode === 202) return 'accepted';
  if (statusCode === 200) return 'duplicate';
  if (statusCode === 404) return null; // unknown source: no series for it
  if (statusCode >= 400 && statusCode < 500) return 'rejected';
  if (statusCode >= 500) return 'error';
  return null;
}

/**
 * Express middleware mounted on /webhooks ahead of the body parser, so it also
 * times and counts requests the parser rejects (413). Only known sources get
 * a series: the source comes from the URL, and an attacker could otherwise
 * create unbounded label values.
 */
export function webhookMetricsMiddleware(
  metrics: MetricsService,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const started = process.hrtime.bigint();
    const source = req.path.split('/')[1] ?? '';
    if (isWebhookSource(source)) {
      res.once('finish', () => {
        const outcome = outcomeFor(res.statusCode);
        if (outcome) {
          const seconds = Number(process.hrtime.bigint() - started) / 1e9;
          metrics.recordWebhook(source, outcome, seconds);
        }
      });
    }
    next();
  };
}
