import { Module } from '@nestjs/common';
import { PrismaModule } from './common/prisma.module';
import { HealthModule } from './health/health.module';

/** Root module of the HTTP server (src/main.ts). */
@Module({
  imports: [PrismaModule, HealthModule],
})
export class AppModule {}
