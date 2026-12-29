import type { EventStatus } from "@eventflow/shared";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";

const STYLES: Record<EventStatus, { label: string; className: string; dot: string }> = {
  PENDING: {
    label: "Pending",
    className: "border-border bg-muted text-muted-foreground",
    dot: "bg-muted-foreground/60",
  },
  PROCESSING: {
    label: "Processing",
    className:
      "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    dot: "bg-sky-500 animate-pulse",
  },
  RETRYING: {
    label: "Retrying",
    className:
      "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    dot: "bg-amber-500",
  },
  SUCCEEDED: {
    label: "Succeeded",
    className:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    dot: "bg-emerald-500",
  },
  DEAD: {
    label: "Dead",
    className: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300",
    dot: "bg-red-500",
  },
};

/** Status of an event as a coloured pill with a dot and a word. */
export function StatusBadge({ status }: { status: EventStatus }) {
  const style = STYLES[status];
  return (
    <Badge
      variant="outline"
      data-status={status}
      className={cn("gap-1.5 font-medium", style.className)}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", style.dot)} />
      {style.label}
    </Badge>
  );
}
