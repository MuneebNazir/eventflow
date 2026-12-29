import { request, type ClientRequest, type IncomingMessage } from 'node:http';
import { waitFor } from './worker-helpers';

/** One parsed server-sent event: a message, or a comment line. */
export interface SseFrame {
  event?: string;
  id?: string;
  data?: string;
  comment?: string;
}

export interface SseConnection {
  status: number;
  headers: IncomingMessage['headers'];
  /** Every frame received so far, in order. */
  frames: SseFrame[];
  /** Raw body text when the server answered without a stream (e.g. 503). */
  body(): string;
  /** Messages of one `event:` type, data parsed as JSON. */
  messages<T>(event: string): T[];
  /** Waits until `predicate` matches a message of that type. */
  waitForMessage<T>(
    event: string,
    predicate: (data: T) => boolean,
    timeoutMs?: number,
  ): Promise<T>;
  /** Drops the connection, as a closed browser tab does. */
  close(): void;
  /** Resolves when the server has ended the response. */
  ended: Promise<void>;
}

/** Parses complete frames from `buffer`; returns the unparsed rest. */
function parseFrames(buffer: string, frames: SseFrame[]): string {
  const blocks = buffer.split('\n\n');
  const rest = blocks.pop() ?? '';
  for (const block of blocks) {
    if (block.trim() === '') continue;
    const frame: SseFrame = {};
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) {
        frame.comment = line.slice(1).trim();
      } else {
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? '' : line.slice(colon + 1).trimStart();
        if (field === 'event') frame.event = value;
        else if (field === 'id') frame.id = value;
        else if (field === 'data') data.push(value);
      }
    }
    if (data.length > 0) frame.data = data.join('\n');
    frames.push(frame);
  }
  return rest;
}

/**
 * Opens GET {baseUrl}/api/stream with plain node:http and collects frames.
 * Resolves once the response headers arrived.
 */
export function openStream(
  baseUrl: string,
  headers: Record<string, string> = {},
): Promise<SseConnection> {
  return new Promise((resolve, reject) => {
    const frames: SseFrame[] = [];
    let pending = '';
    let raw = '';
    let markEnded: () => void = () => undefined;
    const ended = new Promise<void>((done) => {
      markEnded = done;
    });

    const req: ClientRequest = request(
      `${baseUrl}/api/stream`,
      { headers: { Accept: 'text/event-stream', ...headers } },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          raw += chunk;
          pending = parseFrames(pending + chunk, frames);
        });
        res.on('end', markEnded);
        res.on('close', markEnded);
        const connection: SseConnection = {
          status: res.statusCode ?? 0,
          headers: res.headers,
          frames,
          body: () => raw,
          messages: <T>(event: string) =>
            frames
              .filter((frame) => frame.event === event && frame.data)
              .map((frame) => JSON.parse(frame.data as string) as T),
          waitForMessage: <T>(
            event: string,
            predicate: (data: T) => boolean,
            timeoutMs = 10_000,
          ) =>
            waitFor(async () => connection.messages<T>(event).find(predicate), {
              timeoutMs,
              what: `a "${event}" stream message`,
            }),
          close: () => req.destroy(),
          ended,
        };
        resolve(connection);
      },
    );
    req.on('error', (error) => {
      // A destroyed request reports ECONNRESET; ignore it after close().
      if (!req.destroyed) reject(error);
    });
    req.end();
  });
}
