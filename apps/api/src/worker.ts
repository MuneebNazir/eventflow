import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger as PinoNestLogger } from 'nestjs-pino';
import { AppConfig } from './config/app-config.service';
import { WorkerMetricsServer } from './metrics/worker-metrics.server';
import { WorkerRunner } from './queue/worker-runner';
import { WorkerModule } from './worker.module';

/**
 * Worker entrypoint. Same image as the API, different command
 * (`node dist/worker.js`). Processes the events and maintenance queues and
 * serves metrics on WORKER_METRICS_PORT.
 *
 * Shutdown on SIGTERM or SIGINT, each step logged: stop taking jobs and let
 * the active ones finish, close the metrics server, then close the Nest
 * context (BullMQ queues, the Redis client and the Postgres pool). Compose
 * gives the container 30 s (stop_grace_period) before SIGKILL.
 */
async function bootstrap(): Promise<void> {
  const logger = new Logger('Worker');
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(PinoNestLogger));
  app.flushLogs();

  const runner = app.get(WorkerRunner);
  const metricsServer = app.get(WorkerMetricsServer);

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log(`${signal} received, shutting down`);
    try {
      await runner.stop();
      await metricsServer.close();
      logger.log('metrics server closed');
      await app.close();
      logger.log('Shutdown complete');
      process.exitCode = 0;
    } catch (error) {
      logger.error({ err: error }, 'shutdown failed');
      process.exitCode = 1;
    }
  };
  process.once('SIGTERM', (signal) => void shutdown(signal));
  process.once('SIGINT', (signal) => void shutdown(signal));

  const port = await metricsServer.listen(app.get(AppConfig).workerMetricsPort);
  logger.log(`metrics on port ${port}`);
  await runner.start();
}

void bootstrap();
