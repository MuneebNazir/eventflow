import { config } from 'dotenv';
import { defineConfig } from 'prisma/config';

// Prisma 7 does not load .env files itself. Locally the single .env lives at
// the repo root; in Docker the variables come from compose and no file exists.
config({ path: ['.env', '../../.env'], quiet: true });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // process.env instead of env(): `prisma generate` runs at install and in
    // the Docker build without a database URL, and env() would throw there.
    url: process.env.DATABASE_URL ?? '',
  },
});
