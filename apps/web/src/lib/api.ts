import type {
  ConfigResponse,
  EventDetail,
  EventListResponse,
  ReplayResponse,
  SimulateResponse,
  SimulateScenario,
  StatsResponse,
} from "@eventflow/shared";

/**
 * Base URL of the API, inlined at build time. The browser talks to the API
 * directly (reads, the event stream, simulate and replay); there is no
 * Next.js route in between and no credential in this bundle.
 */
export const API_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001"
).replace(/\/+$/, "");

export const REPO_URL = process.env.NEXT_PUBLIC_REPO_URL ?? "";

/** A non-2xx answer from the API, or a network failure (status 0). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Seconds from Retry-After, on a 429. */
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "ApiError";
  }

  get isRateLimited(): boolean {
    return this.status === 429;
  }
}

/** The text shown for a 429: plain words, with the wait when known. */
export function rateLimitMessage(error: ApiError): string {
  const wait =
    error.retryAfterSeconds !== null
      ? ` Try again in ${error.retryAfterSeconds} s.`
      : " Try again in a minute.";
  return `Rate limit reached: the public demo allows a few actions per minute.${wait}`;
}

/** Human-readable message for any error thrown by this module. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.isRateLimited ? rateLimitMessage(error) : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

async function request<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
      },
      cache: "no-store",
    });
  } catch {
    throw new ApiError("The API is not reachable.", 0);
  }
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const retryAfter = Number(response.headers.get("Retry-After"));
    const message =
      typeof body === "object" && body !== null && "message" in body
        ? String((body as { message: unknown }).message)
        : `Request failed with status ${response.status}`;
    throw new ApiError(
      message,
      response.status,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    );
  }
  return { status: response.status, body: body as T };
}

export async function getConfig(): Promise<ConfigResponse> {
  return (await request<ConfigResponse>("/api/config")).body;
}

export async function getStats(): Promise<StatsResponse> {
  return (await request<StatsResponse>("/api/stats?window=24h")).body;
}

export interface EventFilter {
  status: string;
  source: string;
  q: string;
}

export const EMPTY_FILTER: EventFilter = { status: "", source: "", q: "" };

export async function listEvents(
  filter: EventFilter,
  cursor: string | null = null,
): Promise<EventListResponse> {
  const params = new URLSearchParams();
  if (filter.status) params.set("status", filter.status);
  if (filter.source) params.set("source", filter.source);
  if (filter.q.trim()) params.set("q", filter.q.trim());
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  return (await request<EventListResponse>(`/api/events${query ? `?${query}` : ""}`)).body;
}

export async function getEvent(id: string): Promise<EventDetail> {
  return (await request<EventDetail>(`/api/events/${encodeURIComponent(id)}`)).body;
}

export async function simulate(scenario: SimulateScenario): Promise<SimulateResponse> {
  return (
    await request<SimulateResponse>("/api/simulate", {
      method: "POST",
      body: JSON.stringify({ scenario }),
    })
  ).body;
}

export async function replayEvent(id: string): Promise<ReplayResponse> {
  return (
    await request<ReplayResponse>(`/api/events/${encodeURIComponent(id)}/replay`, {
      method: "POST",
    })
  ).body;
}

export const STREAM_URL = `${API_URL}/api/stream`;
