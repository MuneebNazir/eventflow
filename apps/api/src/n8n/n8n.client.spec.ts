import { createServer, type Server } from 'node:http';
import type { AppConfig } from '../config/app-config.service';
import { N8nClient } from './n8n.client';
import { N8nCallError } from './n8n.errors';

/** Classification of n8n responses (docs/SPEC.md, WORKER), against a local server. */
describe('N8nClient', () => {
  let server: Server;
  let port: number;
  let reply: { status: number; body: string; delayMs?: number };

  const request = {
    eventId: '0b8f5a52-1d2e-4b1a-9c3d-5e6f7a8b9c0d',
    source: 'demo',
    eventType: 'lead.created',
    payload: { name: 'Ada' },
    attempt: 1,
    replayCount: 0,
  };

  const client = (url = `http://127.0.0.1:${port}`) =>
    new N8nClient({
      n8nUrl: url,
      n8nSharedSecret: 'secret-0123456789abcdef',
      n8nTimeoutMs: 300,
    } as AppConfig);

  async function failure(c = client()): Promise<N8nCallError> {
    try {
      await c.enrich(request);
    } catch (error) {
      if (error instanceof N8nCallError) return error;
      throw error;
    }
    throw new Error('expected enrich() to throw');
  }

  beforeAll(async () => {
    server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        const send = () => {
          res.writeHead(reply.status, { 'Content-Type': 'application/json' });
          res.end(reply.body);
        };
        if (reply.delayMs) setTimeout(send, reply.delayMs);
        else send();
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
    const address = server.address();
    port = typeof address === 'object' && address ? address.port : 0;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('returns the parsed result for a valid 200', async () => {
    reply = {
      status: 200,
      body: '{"score":72,"tier":"hot","summary":"ok","scoredBy":"llm","notified":true}',
    };
    await expect(client().enrich(request)).resolves.toEqual({
      httpStatus: 200,
      result: {
        score: 72,
        tier: 'hot',
        summary: 'ok',
        scoredBy: 'llm',
        notified: true,
      },
    });
  });

  it.each([500, 502, 503, 408, 429])(
    'treats %i as retryable',
    async (status) => {
      reply = { status, body: '{"error":"x"}' };
      const error = await failure();
      expect(error.retryable).toBe(true);
      expect(error.httpStatus).toBe(status);
    },
  );

  it.each([400, 401, 403, 404, 422])(
    'treats %i as unrecoverable',
    async (status) => {
      reply = { status, body: '' };
      const error = await failure();
      expect(error.retryable).toBe(false);
      expect(error.message).toBe(`n8n responded ${status}: (empty body)`);
    },
  );

  it('treats a 200 that is not JSON as unrecoverable', async () => {
    reply = { status: 200, body: '<html>' };
    const error = await failure();
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('not JSON');
  });

  it('treats a 200 that breaks the contract as unrecoverable', async () => {
    reply = { status: 200, body: '{"score":"high"}' };
    const error = await failure();
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('breaks the contract');
  });

  it('treats a timeout as retryable', async () => {
    reply = { status: 200, body: '{}', delayMs: 1000 };
    const error = await failure();
    expect(error.retryable).toBe(true);
    expect(error.httpStatus).toBeNull();
    expect(error.message).toBe('n8n did not answer within 300 ms');
  });

  it('treats a refused connection as retryable', async () => {
    const error = await failure(client('http://127.0.0.1:1'));
    expect(error.retryable).toBe(true);
    expect(error.httpStatus).toBeNull();
    expect(error.message).toMatch(/^n8n request failed \(fetch failed/);
  });
});
