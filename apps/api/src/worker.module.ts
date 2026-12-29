import { Module } from '@nestjs/common';
import { PrismaModule } from './common/prisma.module';

/**
 * Root module of the worker process (src/worker.ts). It has no HTTP routes.
 * Queue processors and the metrics server are added in session 3.
 */
@Module({
  imports: [PrismaModule],
})
export class WorkerModule {}
