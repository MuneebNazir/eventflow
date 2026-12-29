import { createServer, type Server } from 'node:http';
import { Injectable, Logger } from '@nestjs/common';
import { contentType } from 'prom-client';
import { WorkerMetricsService } from './worker-metrics.service';

/**
 * Minimal HTTP server of the worker process: GET /metrics (Prometheus) and
 * GET /health (liveness, used by the compose healthcheck). Nothing else.
 */
@Injectable()
export class WorkerMetricsServer {
  private readonly logger = new Logger(WorkerMetricsServer.name);
  private server: Server | null = null;

  constructor(private readonly metrics: WorkerMetricsService) {}

  async listen(port: number, host = '0.0.0.0'): Promise<number> {
    const server = createServer((req, res) => {
      const path = (req.url ?? '').split('?')[0];
      if (req.method !== 'GET') {
        res.writeHead(405).end();
        return;
      }
      if (path === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"status":"ok"}');
        return;
      }
      if (path !== '/metrics') {
        res.writeHead(404).end();
        return;
      }
      this.metrics.metrics().then(
        (body) => {
          res.writeHead(200, { 'Content-Type': contentType });
          res.end(body);
        },
        (error: unknown) => {
          this.logger.error({ err: error }, 'collecting metrics failed');
          res.writeHead(500).end();
        },
      );
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve());
    });
    this.server = server;
    const address = server.address();
    return typeof address === 'object' && address ? address.port : port;
  }

  async close(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
