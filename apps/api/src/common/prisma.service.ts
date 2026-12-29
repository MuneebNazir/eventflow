import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppConfig } from '../config/app-config.service';
import { PrismaClient } from '../generated/prisma/client';

/**
 * Prisma 7 client wired to Postgres through the `@prisma/adapter-pg` driver
 * adapter, following the Prisma 7 NestJS guide. The client is generated into
 * src/generated/prisma by `prisma generate`.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: AppConfig) {
    super({ adapter: new PrismaPg({ connectionString: config.databaseUrl }) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    new Logger(PrismaService.name).log('Postgres connection closed');
  }
}
