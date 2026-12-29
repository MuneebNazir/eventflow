"use client";

import { useEffect, useState } from "react";
import { InboxIcon, Loader2Icon, RotateCcwIcon, SearchIcon } from "lucide-react";
import { EVENT_STATUSES, WEBHOOK_SOURCES, type EventListItem } from "@eventflow/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { EventFilter } from "@/lib/api";
import { formatLatency, formatTime } from "@/lib/format";
import { StatusBadge } from "./status-badge";

const ALL = "all";

const STATUS_ITEMS = [
  { value: ALL, label: "All statuses" },
  ...EVENT_STATUSES.map((status) => ({
    value: status,
    label: status.charAt(0) + status.slice(1).toLowerCase(),
  })),
];

const SOURCE_ITEMS = [
  { value: ALL, label: "All sources" },
  ...WEBHOOK_SOURCES.map((source) => ({ value: source, label: source })),
];

interface EventTableProps {
  rows: EventListItem[];
  filter: EventFilter;
  onFilterChange: (filter: EventFilter) => void;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onSelect: (id: string) => void;
  /** null hides the Replay buttons (read-only mode). */
  onReplay: ((id: string) => void) | null;
  replaying: ReadonlySet<string>;
}

/** Debounces the search box so each keystroke does not refetch. */
function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function SearchBox({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  const [text, setText] = useState(value);
  const debounced = useDebounced(text, 300);
  useEffect(() => {
    if (debounced !== value) onChange(debounced);
    // Only a change of the typed text should search.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  return (
    <div className="relative w-full sm:w-72">
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        aria-label="Search by event id or idempotency key"
        placeholder="Event id or idempotency key"
        className="pl-8"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </div>
  );
}

function attemptsLabel(row: EventListItem): string {
  return row.replayCount > 0 ? `${row.attemptCount} (replay ${row.replayCount})` : String(row.attemptCount);
}

function SkeletonRows() {
  return Array.from({ length: 5 }, (_, index) => (
    <TableRow key={index}>
      {Array.from({ length: 7 }, (_, cell) => (
        <TableCell key={cell}>
          <Skeleton className="h-4 w-full max-w-24" />
        </TableCell>
      ))}
    </TableRow>
  ));
}

/** The event log: filters, rows, Load more, and Replay on DEAD rows. */
export function EventTable(props: EventTableProps) {
  const { rows, filter, onFilterChange, loading, error, onReplay, replaying } = props;
  const filtered = Boolean(filter.status || filter.source || filter.q.trim());

  return (
    <section aria-label="Event log" className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-sm font-medium">Event log</h2>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Select
            items={STATUS_ITEMS}
            value={filter.status || ALL}
            onValueChange={(value) =>
              onFilterChange({ ...filter, status: !value || value === ALL ? "" : String(value) })
            }
          >
            <SelectTrigger aria-label="Filter by status" className="w-full sm:w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_ITEMS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            items={SOURCE_ITEMS}
            value={filter.source || ALL}
            onValueChange={(value) =>
              onFilterChange({ ...filter, source: !value || value === ALL ? "" : String(value) })
            }
          >
            <SelectTrigger aria-label="Filter by source" className="w-full sm:w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SOURCE_ITEMS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <SearchBox value={filter.q} onChange={(q) => onFilterChange({ ...filter, q })} />
        </div>
      </div>

      <div className="overflow-hidden rounded-xl ring-1 ring-foreground/10">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className="pl-4">Time</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Attempts</TableHead>
              <TableHead className="text-right">Latency</TableHead>
              <TableHead className="pr-4 text-right">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && rows.length === 0 ? <SkeletonRows /> : null}
            {!loading && error && rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={7} className="py-10 text-center">
                  <p role="alert" className="text-sm text-muted-foreground">
                    Could not load events: {error}
                  </p>
                  <Button variant="outline" size="sm" className="mt-3" onClick={props.onRetry}>
                    Try again
                  </Button>
                </TableCell>
              </TableRow>
            ) : null}
            {!loading && !error && rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={7} className="py-12 text-center text-muted-foreground">
                  <InboxIcon className="mx-auto mb-2 size-6 opacity-60" />
                  <p className="text-sm">
                    {filtered
                      ? "No events match these filters."
                      : "No events yet. Send one with the Simulate buttons or scripts/send-webhook.sh."}
                  </p>
                </TableCell>
              </TableRow>
            ) : null}
            {rows.map((row) => (
              <TableRow
                key={row.id}
                data-event-id={row.id}
                data-status={row.status}
                className="cursor-pointer"
                onClick={() => props.onSelect(row.id)}
              >
                <TableCell className="pl-4 font-mono text-xs tabular-nums">
                  <time dateTime={row.receivedAt} title={row.id}>
                    {formatTime(row.receivedAt)}
                  </time>
                </TableCell>
                <TableCell>{row.source}</TableCell>
                <TableCell className="text-muted-foreground">{row.eventType ?? "—"}</TableCell>
                <TableCell>
                  <StatusBadge status={row.status} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{attemptsLabel(row)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatLatency(row.latencyMs)}</TableCell>
                <TableCell className="pr-4 text-right">
                  {onReplay && row.status === "DEAD" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={replaying.has(row.id)}
                      onClick={(event) => {
                        event.stopPropagation();
                        onReplay(row.id);
                      }}
                    >
                      {replaying.has(row.id) ? (
                        <Loader2Icon data-icon="inline-start" className="animate-spin" />
                      ) : (
                        <RotateCcwIcon data-icon="inline-start" />
                      )}
                      Replay
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {error && rows.length > 0 ? (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}
      {props.hasMore ? (
        <div className="flex justify-center">
          <Button variant="outline" onClick={props.onLoadMore} disabled={props.loadingMore}>
            {props.loadingMore ? <Loader2Icon data-icon="inline-start" className="animate-spin" /> : null}
            Load more
          </Button>
        </div>
      ) : null}
    </section>
  );
}
