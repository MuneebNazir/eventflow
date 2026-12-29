import type { AddressInfo } from 'node:net';
import {
  BadGatewayException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Redis } from 'ioredis';
import type {
  SimulateResponse,
  SimulateScenario,
  SimulatedDelivery,
} from '@eventflow/shared';
import { REDIS } from '../common/redis.module';
import { AppConfig } from '../config/app-config.service';
import { computeSignature } from '../webhooks/webhook-signature';
import { fakeLead } from './fake-lead';

/** Deadline for one call to POST /webhooks/demo. */
const DELIVERY_TIMEOUT_MS = 5_000;

/** Global daily counter of simulate calls (demo mode), one key per UTC day. */
export function simulateDailyKey(now = new Date()): string {
  return `rl:simulate-daily:${now.toISOString().slice(0, 10)}`;
}

function secondsUntilUtcMidnight(now = new Date()): number {
  const midnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  return Math.max(1, Math.ceil((midnight - now.getTime()) / 1000));
}

/** 429 for the global daily cap; the controller sends Retry-After. */
export class DailyCapExceededException extends HttpException {
  constructor(
    cap: number,
    readonly retryAfterSeconds: number,
  ) {
    super(
      `Daily simulate limit reached (${cap} per day)`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

export interface SimulateResult {
  /** Status of the first delivery; the endpoint answers with it. */
  httpStatus: number;
  body: SimulateResponse;
}

/**
 * POST /api/simulate: builds a fake lead on the server, signs it with the
 * demo secret and sends it to this process's own POST /webhooks/demo over
 * HTTP, so it takes exactly the path of a real webhook. The secret never
 * leaves the server.
 */
@Injectable()
export class SimulateService {
  private readonly logger = new Logger(SimulateService.name);

  constructor(
    private readonly config: AppConfig,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly adapterHost: HttpAdapterHost,
  ) {}

  async run(
    scenario: SimulateScenario,
    requestId?: string,
  ): Promise<SimulateResult> {
    if (this.config.demoMode) await this.countAgainstDailyCap();

    const lead = fakeLead({
      failUntilReplay: scenario === 'downstream_failure',
    });
    const body = JSON.stringify(lead);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Timestamp': timestamp,
      'X-Signature': `sha256=${computeSignature(
        this.config.webhookSecret('demo'),
        timestamp,
        Buffer.from(body),
      )}`,
      'X-Idempotency-Key': lead.id,
    };
    if (requestId) headers['X-Request-Id'] = requestId;

    const deliveries: SimulatedDelivery[] = [await this.deliver(body, headers)];
    if (scenario === 'duplicate') {
      // The same signed request again: the sender's retry.
      deliveries.push(await this.deliver(body, headers));
    }

    const first = deliveries[0] as SimulatedDelivery;
    const eventId =
      typeof first.body === 'object' &&
      first.body !== null &&
      'eventId' in first.body &&
      typeof first.body.eventId === 'string'
        ? first.body.eventId
        : null;
    this.logger.log(
      { scenario, eventId, statuses: deliveries.map((d) => d.status) },
      'simulated webhook sent',
    );
    return {
      httpStatus: first.status,
      body: { scenario, eventId, deliveries },
    };
  }

  /** 429 once SIMULATE_DAILY_CAP calls were made today (UTC), by anyone. */
  private async countAgainstDailyCap(): Promise<void> {
    const key = simulateDailyKey();
    const results = await this.redis
      .multi()
      .incr(key)
      .expire(key, 2 * 86_400, 'NX')
      .exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    if (count > this.config.simulateDailyCap) {
      throw new DailyCapExceededException(
        this.config.simulateDailyCap,
        secondsUntilUtcMidnight(),
      );
    }
  }

  private async deliver(
    body: string,
    headers: Record<string, string>,
  ): Promise<SimulatedDelivery> {
    let response: Response;
    try {
      response = await fetch(`${this.ingestBaseUrl()}/webhooks/demo`, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.error({ err: error }, 'simulated delivery failed');
      throw new BadGatewayException('The ingestion endpoint did not answer');
    }
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: return the text as it came.
    }
    return { status: response.status, body: parsed };
  }

  /** This process's own HTTP server, on the port it actually listens on. */
  private ingestBaseUrl(): string {
    const server = this.adapterHost.httpAdapter.getHttpServer() as {
      address(): AddressInfo | string | null;
    };
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new BadGatewayException('The HTTP server is not listening');
    }
    return `http://127.0.0.1:${address.port}`;
  }
}
