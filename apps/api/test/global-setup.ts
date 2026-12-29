import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { useTestEnvironment } from './test-env';

/**
 * Jest globalSetup: creates the test database if it is missing and applies
 * every Prisma migration to it, once per test run.
 */
export default async function globalSetup(): Promise<void> {
  useTestEnvironment();
  const databaseUrl = process.env.DATABASE_URL as string;
  const target = new URL(databaseUrl);
  const databaseName = target.pathname.slice(1);

  const admin = new URL(databaseUrl);
  admin.pathname = '/postgres';
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [databaseName],
    );
    if (rowCount === 0) {
      // Identifiers cannot be bound as parameters; the name was checked to
      // end in _test and is quoted here.
      await client.query(
        `CREATE DATABASE "${databaseName.replaceAll('"', '""')}"`,
      );
    }
  } finally {
    await client.end();
  }

  execFileSync(
    process.execPath,
    [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'],
    { env: process.env, stdio: 'pipe' },
  );
}
