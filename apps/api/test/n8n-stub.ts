import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { EnrichRequest, EnrichResult } from '@eventflow/shared';
import { testN8nStubPort } from './test-env';

/** What the stub does with one request. */
export type StubReply =
  | { status: number; body?: unknown; delayMs?: number }
  /** Never answers (until the stub closes): the worker's timeout must fire. */
  | { hang: true };

export interface StubRequest {
  path: string;
  headers: IncomingHttpHeaders;
  body: EnrichRequest;
  receivedAt: number;
}

export const VALID_RESULT: EnrichResult = {
  score: 85,
  tier: 'hot',
  summary: 'Stub score.',
  scoredBy: 'rules',
  notified: false,
};

/**
 * Stand-in for the n8n webhook, controlled by the test. Replies are taken
 * from a script in order; when the script is empty the default reply is used
 * (200 with a valid contract body unless changed).
 */
export class N8nStub {
  readonly requests: StubRequest[] = [];
  private script: StubReply[] = [];
  private fallback: StubReply = { status: 200, body: VALID_RESULT };
  private readonly server: Server;
  private readonly hanging = new Set<() => void>();

  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        this.requests.push({
          path: req.url ?? '',
          headers: req.headers,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          receivedAt: Date.now(),
        });
        const reply = this.script.shift() ?? this.fallback;
        if ('hang' in reply) {
          const release = () => res.destroy();
          this.hanging.add(release);
          res.on('close', () => this.hanging.delete(release));
          return;
        }
        const send = () => {
          if (res.destroyed) return;
          const text =
            typeof reply.body === 'string'
              ? reply.body
              : JSON.stringify(reply.body ?? {});
          res.writeHead(reply.status, { 'Content-Type': 'application/json' });
          res.end(text);
        };
        if (reply.delayMs) setTimeout(send, reply.delayMs);
        else send();
      });
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(testN8nStubPort(), '127.0.0.1', () => resolve());
    });
  }

  async stop(): Promise<void> {
    for (const release of this.hanging) release();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Replies for the next requests, in order. */
  reply(...replies: StubReply[]): void {
    this.script.push(...replies);
  }

  /** Reply used once the script is empty. */
  setDefault(reply: StubReply): void {
    this.fallback = reply;
  }

  reset(): void {
    this.requests.length = 0;
    this.script = [];
    this.fallback = { status: 200, body: VALID_RESULT };
    for (const release of this.hanging) release();
  }
}
