import { Global, Module } from '@nestjs/common';
import { ConfigModule as NestConfigModule } from '@nestjs/config';
import { AppConfig } from './app-config.service';
import { envSchema } from './env.schema';

/**
 * Loads the environment and validates it against `envSchema` (Zod, through
 * @nestjs/config's Standard Schema support). A missing or invalid variable
 * throws during module initialisation, so the process never starts serving.
 *
 * Locally the single .env lives at the repo root; in Docker the variables come
 * from compose and no file exists. Variables already set in the process (for
 * example by the test setup) take precedence over the file, and are validated
 * too.
 */
@Global()
@Module({
  imports: [
    NestConfigModule.forRoot({
      envFilePath: ['.env', '../../.env'],
      validationSchema: envSchema,
      cache: true,
    }),
  ],
  providers: [AppConfig],
  exports: [AppConfig],
})
export class ConfigModule {}
