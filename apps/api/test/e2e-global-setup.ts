import { e2eEnvironment } from './e2e-env';

/**
 * Jest globalSetup of the e2e suite: fails fast, with the command to run,
 * when the Docker stack is not up and ready.
 */
export default async function globalSetup(): Promise<void> {
  const env = e2eEnvironment();
  const checks = [`${env.apiUrl}/health/ready`, `${env.workerUrl}/health`];
  for (const url of checks) {
    let status: number | string;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      status = response.status;
    } catch (error) {
      status = (error as Error).message;
    }
    if (status !== 200) {
      throw new Error(
        `The e2e suite needs the Docker stack: ${url} answered ${status}. ` +
          'Start it with `docker compose up -d --build` and wait until ' +
          '`docker compose ps` shows api and worker healthy.',
      );
    }
  }
}
