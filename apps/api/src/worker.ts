import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger as PinoNestLogger } from 'nestjs-pino';
import { WorkerModule } from './worker.module';

/**
 * Worker entrypoint. Same image as the API, different command. It starts a
 * Nest application context with no HTTP server. Job processing and the
 * metrics server on port 9100 arrive in session 3; until then nothing holds
 * the event loop open, so a timer keeps the process alive until a signal.
 */
async function bootstrap(): Promise<void> {
  const logger = new Logger('Worker');
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(PinoNestLogger));
  const keepAlive = setInterval(() => undefined, 60_000);

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    logger.log(`${signal} received, shutting down`);
    clearInterval(keepAlive);
    await app.close();
    logger.log('Shutdown complete');
  };
  process.once('SIGTERM', (signal) => void shutdown(signal));
  process.once('SIGINT', (signal) => void shutdown(signal));

  logger.log('Worker started (no processors registered yet)');
}

void bootstrap();
