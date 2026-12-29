"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LockIcon } from "lucide-react";
import { toast } from "sonner";
import type { ConfigResponse, EventDetail, EventListItem, StatsResponse } from "@eventflow/shared";
import { useEventStream } from "@/hooks/use-event-stream";
import {
  ApiError,
  EMPTY_FILTER,
  STREAM_URL,
  errorMessage,
  getConfig,
  getEvent,
  getStats,
  listEvents,
  rateLimitMessage,
  replayEvent,
  type EventFilter,
} from "@/lib/api";
import { appendPage, applyEventUpdate } from "@/lib/event-rows";
import { shortId } from "@/lib/format";
import { EventDrawer } from "./event-drawer";
import { EventTable } from "./event-table";
import { Header } from "./header";
import { SimulateBar } from "./simulate-bar";
import { StatsCards } from "./stats-cards";

/** The whole dashboard: one page, client-rendered, live over SSE. */
export function Dashboard() {
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);

  const [filter, setFilter] = useState<EventFilter>(EMPTY_FILTER);
  const [rows, setRows] = useState<EventListItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<EventDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [replaying, setReplaying] = useState<ReadonlySet<string>>(new Set());

  // Read by the stream handlers, which must not reconnect on every render.
  const filterRef = useRef(filter);
  const cursorRef = useRef(nextCursor);
  const selectedRef = useRef(selectedId);
  const listRequest = useRef(0);
  const detailTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    filterRef.current = filter;
    cursorRef.current = nextCursor;
    selectedRef.current = selectedId;
  });

  const loadStats = useCallback(
    () =>
      getStats()
        .then((next) => {
          setStats(next);
          setStatsError(null);
        })
        .catch((error: unknown) => setStatsError(errorMessage(error))),
    [],
  );

  /**
   * First page for a filter. Answers to older requests are dropped. Callers
   * that want the loading state set it first.
   */
  const loadFirstPage = useCallback((forFilter: EventFilter) => {
    const request = ++listRequest.current;
    const current = () => request === listRequest.current;
    return listEvents(forFilter)
      .then((page) => {
        if (!current()) return;
        setRows(page.items);
        setNextCursor(page.nextCursor);
        setListError(null);
      })
      .catch((error: unknown) => {
        if (current()) setListError(errorMessage(error));
      })
      .finally(() => {
        if (current()) setLoading(false);
      });
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const event = await getEvent(id);
      if (selectedRef.current !== id) return;
      setDetail(event);
      setDetailError(null);
    } catch (error) {
      if (selectedRef.current !== id) return;
      setDetailError(errorMessage(error));
    }
  }, []);

  /** Refetches the open drawer shortly after its event changed. */
  const scheduleDetailRefresh = useCallback(
    (id: string) => {
      if (detailTimer.current) clearTimeout(detailTimer.current);
      detailTimer.current = setTimeout(() => void loadDetail(id), 150);
    },
    [loadDetail],
  );

  useEffect(() => {
    getConfig()
      .then(setConfig)
      // Without the config, act read-only: hide the actions.
      .catch(() => setConfig({ demoMode: false }));
    void loadStats();
    void loadFirstPage(EMPTY_FILTER);
  }, [loadStats, loadFirstPage]);

  function changeFilter(next: EventFilter) {
    setFilter(next);
    setLoading(true);
    setRows([]);
    setNextCursor(null);
    void loadFirstPage(next);
  }

  const streamStatus = useEventStream(STREAM_URL, {
    onEvent: (item) => {
      setRows((current) =>
        applyEventUpdate(current, item, filterRef.current, {
          hasMore: cursorRef.current !== null,
        }),
      );
      if (selectedRef.current === item.id) scheduleDetailRefresh(item.id);
    },
    onStats: (next) => {
      setStats(next);
      setStatsError(null);
    },
    onReconnect: () => {
      void loadFirstPage(filterRef.current);
      void loadStats();
      if (selectedRef.current) void loadDetail(selectedRef.current);
    },
  });

  async function loadMore() {
    if (!nextCursor) return;
    const request = listRequest.current;
    setLoadingMore(true);
    try {
      const page = await listEvents(filter, nextCursor);
      if (request !== listRequest.current) return;
      setRows((current) => appendPage(current, page.items));
      setNextCursor(page.nextCursor);
    } catch (error) {
      toast.error("Could not load more events", { description: errorMessage(error) });
    } finally {
      setLoadingMore(false);
    }
  }

  function select(id: string) {
    setSelectedId(id);
    setDetail(null);
    setDetailError(null);
    void loadDetail(id);
  }

  async function replay(id: string) {
    setReplaying((current) => new Set(current).add(id));
    try {
      const result = await replayEvent(id);
      toast.success(`Replay queued: event ${shortId(id)}`, {
        description: `202 Accepted. Replay ${result.replayCount} is back in the queue as PENDING.`,
      });
    } catch (error) {
      if (error instanceof ApiError && error.isRateLimited) {
        toast.warning("Slow down", { description: rateLimitMessage(error) });
      } else {
        toast.error("Replay failed", { description: errorMessage(error) });
      }
    } finally {
      setReplaying((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  }

  const demoMode = config?.demoMode === true;
  const onReplay = demoMode ? (id: string) => void replay(id) : null;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-6 sm:px-6">
      <Header streamStatus={streamStatus} />
      <StatsCards stats={stats} error={statsError} />
      {config === null ? null : demoMode ? (
        <SimulateBar />
      ) : (
        <p className="flex items-center gap-2 rounded-xl px-4 py-3 text-sm text-muted-foreground ring-1 ring-foreground/10">
          <LockIcon className="size-4 shrink-0" />
          Read-only view. Simulate and Replay need the admin token, and this dashboard never holds it.
        </p>
      )}
      <EventTable
        rows={rows}
        filter={filter}
        onFilterChange={changeFilter}
        loading={loading}
        error={listError}
        onRetry={() => {
          setLoading(true);
          void loadFirstPage(filter);
        }}
        hasMore={nextCursor !== null}
        loadingMore={loadingMore}
        onLoadMore={() => void loadMore()}
        onSelect={select}
        onReplay={onReplay}
        replaying={replaying}
      />
      <EventDrawer
        eventId={selectedId}
        detail={detail}
        error={detailError}
        onClose={() => setSelectedId(null)}
        onReplay={onReplay}
        replaying={selectedId !== null && replaying.has(selectedId)}
      />
    </div>
  );
}
