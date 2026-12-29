import type { StatsResponse } from "@eventflow/shared";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCount, formatLatency, formatPercent } from "@/lib/format";

interface StatsCardsProps {
  stats: StatsResponse | null;
  error: string | null;
}

function StatCard({
  label,
  value,
  detail,
  tone,
}: {
  label: string;
  value: string | null;
  detail: string | null;
  tone?: "danger";
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        {value === null ? (
          <Skeleton className="h-8 w-20" />
        ) : (
          <CardTitle
            className={
              "text-2xl font-semibold tabular-nums group-data-[size=sm]/card:text-2xl" +
              (tone === "danger" ? " text-red-600 dark:text-red-400" : "")
            }
          >
            {value}
          </CardTitle>
        )}
      </CardHeader>
      <CardContent className="text-xs text-muted-foreground">
        {detail === null ? <Skeleton className="h-4 w-32" /> : detail}
      </CardContent>
    </Card>
  );
}

/** Total events (24h), success rate, queue depth and dead letters. */
export function StatsCards({ stats, error }: StatsCardsProps) {
  if (error && !stats) {
    return (
      <div
        role="alert"
        className="rounded-xl px-4 py-6 text-sm text-muted-foreground ring-1 ring-foreground/10"
      >
        Stats are unavailable: {error}
      </div>
    );
  }
  const depth = stats ? stats.queue.waiting + stats.queue.active + stats.queue.delayed : null;
  return (
    <section aria-label="Stats" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatCard
        label="Total events (24h)"
        value={stats ? formatCount(stats.total) : null}
        detail={stats ? `p95 latency ${formatLatency(stats.p95LatencyMs)}` : null}
      />
      <StatCard
        label="Success rate"
        value={stats ? formatPercent(stats.successRate) : null}
        detail={
          stats
            ? `${formatCount(stats.succeeded)} succeeded, ${formatCount(stats.dead)} dead`
            : null
        }
      />
      <StatCard
        label="Queue depth"
        value={depth === null ? null : formatCount(depth)}
        detail={
          stats
            ? `${stats.queue.waiting} waiting, ${stats.queue.active} active, ${stats.queue.delayed} delayed`
            : null
        }
      />
      <StatCard
        label="Dead letters"
        value={stats ? formatCount(stats.dlqCount) : null}
        detail={stats ? "Waiting for replay" : null}
        tone={stats && stats.dlqCount > 0 ? "danger" : undefined}
      />
    </section>
  );
}
