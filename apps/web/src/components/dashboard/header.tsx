import { ExternalLinkIcon, WebhookIcon } from "lucide-react";
import { cn } from "cn";
import { ThemeToggle } from "@/components/theme-toggle";
import { buttonVariants } from "@/components/ui/button";
import type { StreamStatus } from "@/hooks/use-event-stream";
import { REPO_URL } from "@/lib/api";

const STREAM_LABELS: Record<StreamStatus, { label: string; dot: string }> = {
  live: { label: "Live", dot: "bg-emerald-500" },
  reconnecting: { label: "Reconnecting", dot: "bg-amber-500 animate-pulse" },
  connecting: { label: "Connecting", dot: "bg-muted-foreground/60 animate-pulse" },
};

export function Header({ streamStatus }: { streamStatus: StreamStatus }) {
  const stream = STREAM_LABELS[streamStatus];
  return (
    <header className="flex items-center justify-between gap-4 border-b pb-4">
      <div className="flex items-center gap-3">
        <div className="flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <WebhookIcon className="size-5" />
        </div>
        <div>
          <h1 className="text-lg leading-tight font-semibold tracking-tight">EventFlow</h1>
          <p className="text-xs text-muted-foreground">
            Webhook ingestion, retries, dead letters and replay
          </p>
        </div>
      </div>
      <div className="flex items-center gap-1 sm:gap-2">
        <span
          role="status"
          aria-live="polite"
          data-stream-status={streamStatus}
          className="flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-foreground/10"
        >
          <span aria-hidden className={cn("size-2 rounded-full", stream.dot)} />
          {stream.label}
        </span>
        {REPO_URL ? (
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            Repository
            <ExternalLinkIcon data-icon="inline-end" />
          </a>
        ) : null}
        <ThemeToggle />
      </div>
    </header>
  );
}
