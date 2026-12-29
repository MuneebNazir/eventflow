import { Injectable } from '@nestjs/common';
import {
  Counter,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from 'prom-client';
import { WEBHOOK_SOURCES, type WebhookSource } from '@eventflow/shared';

/**
 * Outcome of one POST /webhooks/:source request.
 * accepted (202), duplicate (200), rejected (4xx: bad or stale signature,
 * invalid JSON, body too large), error (5xx, the sender should retry).
 */
export const WEBHOOK_OUTCOMES = [
  'accepted',
  'duplicate',
  'rejected',
  'error',
] as const;
export type WebhookOutcome = (typeof WEBHOOK_OUTCOMES)[number];

/**
 * Prometheus metrics of the API process. Each instance owns its registry, so
 * several Nest apps in one process (the tests) do not collide on the global
 * default registry.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  private readonly webhooksReceived = new Counter({
    name: 'eventflow_webhooks_received_total',
    help: 'Webhook requests received, by source and outcome.',
    labelNames: ['source', 'outcome'] as const,
    registers: [this.registry],
  });

  private readonly ingestDuration = new Histogram({
    name: 'eventflow_ingest_duration_seconds',
    help: 'Time to handle POST /webhooks/:source, from first byte read to response sent.',
    labelNames: ['source', 'outcome'] as const,
    buckets: [
      0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5,
    ],
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry });
    // Export every series from the start, so a count of 0 is visible.
    for (const source of WEBHOOK_SOURCES) {
      for (const outcome of WEBHOOK_OUTCOMES) {
        this.webhooksReceived.inc({ source, outcome }, 0);
      }
    }
  }

  recordWebhook(
    source: WebhookSource,
    outcome: WebhookOutcome,
    durationSeconds: number,
  ): void {
    this.webhooksReceived.inc({ source, outcome });
    this.ingestDuration.observe({ source, outcome }, durationSeconds);
  }

  metrics(): Promise<string> {
    return this.registry.metrics();
  }
}
