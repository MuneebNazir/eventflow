import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventListItem } from "@eventflow/shared";
import { EMPTY_FILTER, type EventFilter } from "@/lib/api";
import { appendPage, applyEventUpdate } from "@/lib/event-rows";
import { RETRY_DELAY_MS, useEventStream } from "./use-event-stream";

function row(overrides: Partial<EventListItem> = {}): EventListItem {
  return {
    id: "aaaaaaaa-0000-4000-8000-000000000001",
    source: "demo",
    eventType: "lead.created",
    status: "PENDING",
    attemptCount: 0,
    replayCount: 0,
    idempotencyKey: "sim_one",
    lastError: null,
    latencyMs: null,
    receivedAt: "2026-12-29T10:00:00.000Z",
    completedAt: null,
    payloadPreview: "{}",
    ...overrides,
  };
}

const older = row({
  id: "aaaaaaaa-0000-4000-8000-000000000001",
  receivedAt: "2026-12-29T10:00:00.000Z",
});
const newer = row({
  id: "bbbbbbbb-0000-4000-8000-000000000002",
  idempotencyKey: "sim_two",
  receivedAt: "2026-12-29T10:00:05.000Z",
});
const filter = (overrides: Partial<EventFilter>): EventFilter => ({
  ...EMPTY_FILTER,
  ...overrides,
});

describe("stream row logic (applyEventUpdate)", () => {
  it("inserts a new row at its place, newest first", () => {
    expect(applyEventUpdate([older], newer, EMPTY_FILTER)).toEqual([newer, older]);
    expect(applyEventUpdate([newer], older, EMPTY_FILTER)).toEqual([newer, older]);
  });

  it("updates a known row in place without moving it", () => {
    const succeeded = { ...older, status: "SUCCEEDED" as const, attemptCount: 1, latencyMs: 40 };
    const rows = applyEventUpdate([newer, older], succeeded, EMPTY_FILTER);
    expect(rows).toEqual([newer, succeeded]);
  });

  it("ignores a snapshot older than the row it would replace", () => {
    const processing = { ...older, status: "PROCESSING" as const, attemptCount: 1 };
    const rows = [processing];
    // The API's PENDING message lost the race against the worker's PROCESSING.
    expect(applyEventUpdate(rows, older, EMPTY_FILTER)).toBe(rows);
    // A replay starts over at attempt 0, but on a higher replay count.
    const dead = { ...older, status: "DEAD" as const, attemptCount: 3 };
    const replayed = { ...older, status: "PENDING" as const, replayCount: 1 };
    expect(applyEventUpdate([dead], replayed, EMPTY_FILTER)).toEqual([replayed]);
  });

  it("ignores a new row that does not match the active filter", () => {
    const rows = [older];
    expect(applyEventUpdate(rows, newer, filter({ status: "DEAD" }))).toBe(rows);
    expect(applyEventUpdate(rows, newer, filter({ source: "crm" }))).toBe(rows);
    expect(applyEventUpdate(rows, newer, filter({ q: "nothing" }))).toBe(rows);
  });

  it("adds a new row that matches the filter, by status, source, id prefix or key", () => {
    const dead = { ...newer, status: "DEAD" as const, attemptCount: 3 };
    expect(applyEventUpdate([], dead, filter({ status: "DEAD", source: "demo" }))).toEqual([dead]);
    expect(applyEventUpdate([], newer, filter({ q: "BBBBBBBB" }))).toEqual([newer]);
    expect(applyEventUpdate([], newer, filter({ q: "two" }))).toEqual([newer]);
  });

  it("drops a row that stops matching the filter", () => {
    const dead = { ...older, status: "DEAD" as const, attemptCount: 3 };
    const replayed = { ...older, status: "PENDING" as const, replayCount: 1 };
    expect(applyEventUpdate([dead], replayed, filter({ status: "DEAD" }))).toEqual([]);
  });

  it("does not append a row past the loaded page while Load more remains", () => {
    const rows = [newer];
    expect(applyEventUpdate(rows, older, EMPTY_FILTER, { hasMore: true })).toBe(rows);
    expect(applyEventUpdate(rows, older, EMPTY_FILTER, { hasMore: false })).toEqual([newer, older]);
  });

  it("Load more keeps the newer snapshot of a row the stream already added", () => {
    const live = { ...older, status: "SUCCEEDED" as const, attemptCount: 1 };
    expect(appendPage([newer, live], [older])).toEqual([newer, live]);
  });
});

/** Minimal EventSource for jsdom, which has none. */
class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];

  readyState = FakeEventSource.CONNECTING;
  closed = false;
  private listeners = new Map<string, Array<(event: Event) => void>>();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close() {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }

  emit(type: string, data?: unknown) {
    if (type === "open") this.readyState = FakeEventSource.OPEN;
    const event =
      data === undefined
        ? new Event(type)
        : new MessageEvent(type, { data: JSON.stringify(data) });
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

describe("useEventStream", () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal("EventSource", FakeEventSource);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function setup() {
    const handlers = { onEvent: vi.fn(), onStats: vi.fn(), onReconnect: vi.fn() };
    const hook = renderHook(() => useEventStream("http://api.test/api/stream", handlers));
    return { handlers, hook, source: () => FakeEventSource.instances.at(-1) as FakeEventSource };
  }

  it("connects straight to the API URL and is Live once open", () => {
    const { hook, source } = setup();
    expect(source().url).toBe("http://api.test/api/stream");
    expect(hook.result.current).toBe("connecting");
    act(() => source().emit("open"));
    expect(hook.result.current).toBe("live");
  });

  it("passes event and stats messages to the handlers", () => {
    const { handlers, source } = setup();
    act(() => {
      source().emit("open");
      source().emit("event", newer);
      source().emit("stats", { total: 1 });
    });
    expect(handlers.onEvent).toHaveBeenCalledWith(newer);
    expect(handlers.onStats).toHaveBeenCalledWith({ total: 1 });
    expect(handlers.onReconnect).not.toHaveBeenCalled();
  });

  it("shows Reconnecting after a drop and asks for a refetch when it is back", () => {
    const { handlers, hook, source } = setup();
    act(() => source().emit("open"));
    act(() => {
      source().readyState = FakeEventSource.CONNECTING;
      source().emit("error");
    });
    expect(hook.result.current).toBe("reconnecting");
    act(() => source().emit("open"));
    expect(hook.result.current).toBe("live");
    expect(handlers.onReconnect).toHaveBeenCalledTimes(1);
  });

  it("opens a new EventSource when the browser gives up (e.g. 503)", () => {
    vi.useFakeTimers();
    const { handlers, source } = setup();
    const first = source();
    act(() => {
      first.readyState = FakeEventSource.CLOSED;
      first.emit("error");
    });
    expect(first.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);
    act(() => vi.advanceTimersByTime(RETRY_DELAY_MS));
    expect(FakeEventSource.instances).toHaveLength(2);
    act(() => source().emit("open"));
    expect(handlers.onReconnect).toHaveBeenCalledTimes(1);
  });

  it("closes the stream on unmount", () => {
    const { hook, source } = setup();
    hook.unmount();
    expect(source().closed).toBe(true);
  });
});
