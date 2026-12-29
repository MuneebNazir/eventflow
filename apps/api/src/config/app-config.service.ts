import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { WebhookSource } from '@eventflow/shared';
import type { Env } from './env.schema';

/**
 * Typed, read-only view of the validated environment. Inject this instead of
 * ConfigService or process.env so every setting has one name and one type.
 */
@Injectable()
export class AppConfig {
  constructor(private readonly config: ConfigService<Env, true>) {}

  private get<K extends keyof Env>(key: K): Env[K] {
    return this.config.get(key, { infer: true });
  }

  get nodeEnv(): Env['NODE_ENV'] {
    return this.get('NODE_ENV');
  }

  get port(): number {
    return this.get('PORT');
  }

  get logLevel(): Env['LOG_LEVEL'] {
    return this.get('LOG_LEVEL');
  }

  get databaseUrl(): string {
    return this.get('DATABASE_URL');
  }

  get redisUrl(): string {
    return this.get('REDIS_URL');
  }

  get demoMode(): boolean {
    return this.get('DEMO_MODE');
  }

  get adminToken(): string {
    return this.get('ADMIN_TOKEN');
  }

  get backoffBaseMs(): number {
    return this.get('BACKOFF_BASE_MS');
  }

  /** Base URL of n8n, without a trailing slash. */
  get n8nUrl(): string {
    return this.get('N8N_URL').replace(/\/+$/, '');
  }

  get n8nSharedSecret(): string {
    return this.get('N8N_SHARED_SECRET');
  }

  get n8nTimeoutMs(): number {
    return this.get('N8N_TIMEOUT_MS');
  }

  get workerConcurrency(): number {
    return this.get('WORKER_CONCURRENCY');
  }

  get workerMetricsPort(): number {
    return this.get('WORKER_METRICS_PORT');
  }

  /** Origin allowed by the API's CORS policy, without a trailing slash. */
  get webOrigin(): string {
    return this.get('WEB_ORIGIN').replace(/\/+$/, '');
  }

  get streamMaxClients(): number {
    return this.get('STREAM_MAX_CLIENTS');
  }

  get simulateDailyCap(): number {
    return this.get('SIMULATE_DAILY_CAP');
  }

  /** `eventflow:updates`, except in the test suite (see env.schema.ts). */
  get eventUpdatesChannel(): string {
    return this.get('EVENT_UPDATES_CHANNEL');
  }

  /** Signing secret for a webhook source (env `WEBHOOK_SECRET_<SOURCE>`). */
  webhookSecret(source: WebhookSource): string {
    switch (source) {
      case 'demo':
        return this.get('WEBHOOK_SECRET_DEMO');
      case 'crm':
        return this.get('WEBHOOK_SECRET_CRM');
    }
  }
}
