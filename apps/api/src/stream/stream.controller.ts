import { Controller, type MessageEvent, Sse, SseSignal } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { StreamHub } from './stream.hub';

@Controller('api')
export class StreamController {
  constructor(private readonly hub: StreamHub) {}

  /**
   * GET /api/stream, server-sent events: `event` (one changed row, list
   * shape), `stats` (at most once per second, after a change) and a
   * `: heartbeat` comment every 15 s. Nest sets the SSE headers, including
   * `X-Accel-Buffering: no`. 503 above STREAM_MAX_CLIENTS connections.
   */
  @Sse('stream')
  stream(@SseSignal() signal: AbortSignal): Observable<MessageEvent> {
    return this.hub.connect(signal);
  }
}
