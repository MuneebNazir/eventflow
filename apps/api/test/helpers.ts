import { createHmac } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/common/prisma.service';
import { REDIS } from '../src/common/redis.module';
import { EVENTS_QUEUE } from '../src/queue/queue.constants';

export interface TestApp {
  app: NestExpressApplication;
  /** http://127.0.0.1:<port> of the listening app. */
  baseUrl: string;
  prisma: PrismaService;
  redis: Redis;
  eventsQueue: Queue;
}

/** Boots the real AppModule, with the same HTTP setup as src/main.ts. */
export async function createTestApp(): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bodyParser: false,
    bufferLogs: true,
  });
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  return {
    app,
    baseUrl: await app.getUrl(),
    prisma: app.get(PrismaService),
    redis: app.get<Redis>(REDIS),
    eventsQueue: app.get<Queue>(getQueueToken(EVENTS_QUEUE)),
  };
}

/** Empties the test database and the test Redis db (index checked in test-env.ts). */
export async function resetState({ prisma, redis }: TestApp): Promise<void> {
  await prisma.$executeRawUnsafe('TRUNCATE events CASCADE');
  await redis.flushdb();
}

/** Headers for a correctly signed request, as a sender would build them. */
export function signedHeaders(
  secret: string,
  body: string,
  options: { timestamp?: number; idempotencyKey?: string } = {},
): Record<string, string> {
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Timestamp': timestamp,
    'X-Signature': `sha256=${signature}`,
  };
  if (options.idempotencyKey !== undefined) {
    headers['X-Idempotency-Key'] = options.idempotencyKey;
  }
  return headers;
}

export function demoSecret(): string {
  const secret = process.env.WEBHOOK_SECRET_DEMO;
  if (!secret) throw new Error('WEBHOOK_SECRET_DEMO is not set');
  return secret;
}
