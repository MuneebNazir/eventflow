"use client";

import { Loader2Icon, RotateCcwIcon } from "lucide-react";
import type { EventAttemptItem, EventDetail } from "@eventflow/shared";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime, formatLatency, prettyJson } from "@/lib/format";
import { StatusBadge } from "./status-badge";

interface EventDrawerProps {
  eventId: string | null;
  detail: EventDetail | null;
  error: string | null;
  onClose: () => void;
  /** null hides the Replay button (read-only mode). */
  onReplay: ((id: string) => void) | null;
  replaying: boolean;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </section>
  );
}

function JsonBlock({ value, label }: { value: unknown; label: string }) {
  return (
    <pre
      aria-label={label}
      className="max-h-72 overflow-auto rounded-lg bg-muted/60 p-3 font-mono text-xs leading-relaxed"
    >
      {prettyJson(value)}
    </pre>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm">{value}</dd>
    </div>
  );
}

function AttemptItem({ attempt }: { attempt: EventAttemptItem }) {
  const failed = attempt.outcome === "FAILED";
  return (
    <li className="relative pb-4 pl-5 last:pb-0">
      <span
        aria-hidden
        className={cn(
          "absolute top-1.5 left-0 size-2.5 rounded-full ring-4 ring-popover",
          failed ? "bg-red-500" : "bg-emerald-500",
        )}
      />
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
        <span className="font-medium">
          Replay {attempt.replayNo}, attempt {attempt.attemptNo}
        </span>
        <span className={failed ? "text-red-600 dark:text-red-400" : "text-emerald-600 dark:text-emerald-400"}>
          {failed ? "Failed" : "Succeeded"}
        </span>
        <span className="text-xs text-muted-foreground">
          {attempt.httpStatus !== null ? `HTTP ${attempt.httpStatus} · ` : ""}
          {attempt.durationMs} ms · {formatDateTime(attempt.startedAt)}
        </span>
      </div>
      {attempt.errorMessage ? (
        <p className="mt-1 text-xs break-words text-red-700 dark:text-red-300">{attempt.errorMessage}</p>
      ) : null}
      {attempt.errorStack ? (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer text-muted-foreground select-none">Stack trace</summary>
          <pre className="mt-1 max-h-56 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[11px] leading-relaxed">
            {attempt.errorStack}
          </pre>
        </details>
      ) : null}
    </li>
  );
}

/** Side drawer with everything about one event. */
export function EventDrawer({ eventId, detail, error, onClose, onReplay, replaying }: EventDrawerProps) {
  const shown = detail && detail.id === eventId ? detail : null;
  return (
    <Sheet open={eventId !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent side="right" className="w-full gap-0 sm:max-w-2xl data-[side=right]:sm:max-w-2xl">
        <SheetHeader className="border-b">
          <SheetTitle className="flex items-center gap-2">
            Event
            {shown ? <StatusBadge status={shown.status} /> : null}
          </SheetTitle>
          <SheetDescription className="font-mono text-xs break-all">{eventId}</SheetDescription>
        </SheetHeader>

        <div className="flex flex-1 flex-col gap-6 overflow-y-auto p-4">
          {error && !shown ? (
            <p role="alert" className="text-sm text-muted-foreground">
              Could not load this event: {error}
            </p>
          ) : null}
          {!shown && !error ? (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : null}
          {shown ? (
            <>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Fact label="Source" value={shown.source} />
                <Fact label="Type" value={shown.eventType ?? "—"} />
                <Fact label="Idempotency key" value={<span className="font-mono text-xs break-all">{shown.idempotencyKey}</span>} />
                <Fact label="Received" value={formatDateTime(shown.receivedAt)} />
                <Fact label="Completed" value={formatDateTime(shown.completedAt)} />
                <Fact label="Latency" value={formatLatency(shown.latencyMs)} />
              </dl>

              {shown.deadLetter ? (
                <Section title="Dead letter">
                  <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-sm">
                    <p className="font-medium">
                      {shown.deadLetter.reason === "MAX_ATTEMPTS"
                        ? `Gave up after ${shown.deadLetter.attemptsMade} attempts (MAX_ATTEMPTS)`
                        : "Unrecoverable error (UNRECOVERABLE)"}
                    </p>
                    <p className="mt-1 text-xs break-words text-muted-foreground">{shown.deadLetter.errorMessage}</p>
                    <p className="mt-2 text-xs text-muted-foreground">
                      Failed {formatDateTime(shown.deadLetter.failedAt)}
                      {shown.deadLetter.replayedAt
                        ? ` · replayed ${formatDateTime(shown.deadLetter.replayedAt)}`
                        : ""}
                    </p>
                  </div>
                </Section>
              ) : null}

              <Section title={`Attempts (${shown.attempts.length})`}>
                {shown.attempts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No attempt yet.</p>
                ) : (
                  <ol className="relative ml-1 border-l border-border pl-0 [&>li]:-ml-[5px]">
                    {shown.attempts.map((attempt) => (
                      <AttemptItem key={attempt.id} attempt={attempt} />
                    ))}
                  </ol>
                )}
              </Section>

              <Section title="Payload">
                <JsonBlock value={shown.payload} label="Payload JSON" />
              </Section>

              <Section title="Result">
                {shown.result ? (
                  <JsonBlock value={shown.result} label="Result JSON" />
                ) : (
                  <p className="text-sm text-muted-foreground">No result yet.</p>
                )}
              </Section>
            </>
          ) : null}
        </div>

        {onReplay && shown?.status === "DEAD" ? (
          <SheetFooter className="border-t">
            <Button onClick={() => onReplay(shown.id)} disabled={replaying}>
              {replaying ? (
                <Loader2Icon data-icon="inline-start" className="animate-spin" />
              ) : (
                <RotateCcwIcon data-icon="inline-start" />
              )}
              Replay event
            </Button>
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
