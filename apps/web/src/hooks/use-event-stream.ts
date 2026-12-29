"use client";

import { useEffect, useRef, useState } from "react";
import type { EventListItem, StatsResponse } from "@eventflow/shared";

export type StreamStatus = "connecting" | "live" | "reconnecting";

export interface EventStreamHandlers {
  /** One `event` message: a changed row in list shape. */
  onEvent: (item: EventListItem) => void;
  /** One `stats` message. */
  onStats: (stats: StatsResponse) => void;
  /**
   * The stream is open again after a drop. Messages sent while it was down
   * are lost, so the caller refetches the first page and the stats.
   */
  onReconnect: () => void;
}

/** Delay before reopening a stream the browser gave up on (e.g. a 503). */
export const RETRY_DELAY_MS = 3_000;

function parse<T>(event: MessageEvent<string>): T | null {
  try {
    return JSON.parse(event.data) as T;
  } catch {
    return null;
  }
}

/**
 * Live updates from GET /api/stream over the browser's EventSource,
 * connected straight to the API (NEXT_PUBLIC_API_URL). EventSource reconnects
 * by itself after a network drop; when it gives up (the server answered with
 * an error status, readyState CLOSED) the hook opens a new one after
 * RETRY_DELAY_MS. Handlers are read through a ref, so a re-render never
 * reconnects.
 */
export function useEventStream(url: string, handlers: EventStreamHandlers): StreamStatus {
  const [status, setStatus] = useState<StreamStatus>("connecting");
  const handlersRef = useRef(handlers);

  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let openedBefore = false;
    let disposed = false;

    const connect = () => {
      source = new EventSource(url);
      source.addEventListener("open", () => {
        setStatus("live");
        if (openedBefore) handlersRef.current.onReconnect();
        openedBefore = true;
      });
      source.addEventListener("event", (message) => {
        const item = parse<EventListItem>(message as MessageEvent<string>);
        if (item) handlersRef.current.onEvent(item);
      });
      source.addEventListener("stats", (message) => {
        const stats = parse<StatsResponse>(message as MessageEvent<string>);
        if (stats) handlersRef.current.onStats(stats);
      });
      source.addEventListener("error", () => {
        if (disposed) return;
        setStatus(openedBefore ? "reconnecting" : "connecting");
        if (source?.readyState === EventSource.CLOSED) {
          source.close();
          // The next successful open counts as a reconnect.
          openedBefore = true;
          retryTimer = setTimeout(connect, RETRY_DELAY_MS);
        }
      });
    };

    connect();
    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      source?.close();
    };
  }, [url]);

  return status;
}
