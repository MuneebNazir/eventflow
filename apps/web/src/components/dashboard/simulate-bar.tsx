"use client";

import { useState } from "react";
import { CopyIcon, SendIcon, ServerCrashIcon } from "lucide-react";
import { toast } from "sonner";
import type { SimulateResponse, SimulateScenario } from "@eventflow/shared";
import { Button } from "@/components/ui/button";
import { ApiError, errorMessage, rateLimitMessage, simulate } from "@/lib/api";
import { shortId } from "@/lib/format";

const SCENARIOS: Array<{
  scenario: SimulateScenario;
  label: string;
  icon: typeof SendIcon;
}> = [
  { scenario: "valid", label: "Valid", icon: SendIcon },
  { scenario: "duplicate", label: "Duplicate", icon: CopyIcon },
  { scenario: "downstream_failure", label: "Downstream failure", icon: ServerCrashIcon },
];

const STATUS_TEXT: Record<number, string> = {
  200: "200 OK",
  202: "202 Accepted",
};

function statusText(status: number): string {
  return STATUS_TEXT[status] ?? String(status);
}

/** Toast title and description for a simulate response. */
export function describeSimulation(response: SimulateResponse): {
  title: string;
  description: string;
} {
  const statuses = response.deliveries.map((d) => statusText(d.status));
  const event = response.eventId ? `event ${shortId(response.eventId)}` : "no event id";
  switch (response.scenario) {
    case "duplicate":
      return {
        title: `Duplicate: ${statuses.join(", then ")}`,
        description: `The same signed webhook was sent twice; both answers name ${event}.`,
      };
    case "downstream_failure":
      return {
        title: `Downstream failure: ${statuses[0]}`,
        description: `${event} will fail in n8n until it is replayed.`,
      };
    default:
      return {
        title: `Valid: ${statuses[0]}`,
        description: `A signed lead was sent to POST /webhooks/demo as ${event}.`,
      };
  }
}

/**
 * Three buttons that ask the API to send a signed demo webhook. The payload
 * is built on the server; the browser sends only the scenario name.
 */
export function SimulateBar() {
  const [pending, setPending] = useState<SimulateScenario | null>(null);

  async function run(scenario: SimulateScenario) {
    setPending(scenario);
    try {
      const response = await simulate(scenario);
      const { title, description } = describeSimulation(response);
      toast.success(title, { description });
    } catch (error) {
      if (error instanceof ApiError && error.isRateLimited) {
        toast.warning("Slow down", { description: rateLimitMessage(error) });
      } else {
        toast.error("Simulation failed", { description: errorMessage(error) });
      }
    } finally {
      setPending(null);
    }
  }

  return (
    <section
      aria-label="Simulate a webhook"
      className="flex flex-col gap-3 rounded-xl px-4 py-3 ring-1 ring-foreground/10 sm:flex-row sm:items-center sm:justify-between"
    >
      <div>
        <h2 className="text-sm font-medium">Simulate a webhook</h2>
        <p className="text-xs text-muted-foreground">
          The API signs a fake lead with the demo secret and posts it to its own webhook endpoint.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {SCENARIOS.map(({ scenario, label, icon: Icon }) => (
          <Button
            key={scenario}
            variant={scenario === "downstream_failure" ? "outline" : "secondary"}
            disabled={pending !== null}
            onClick={() => void run(scenario)}
          >
            <Icon data-icon="inline-start" />
            {label}
          </Button>
        ))}
      </div>
    </section>
  );
}
