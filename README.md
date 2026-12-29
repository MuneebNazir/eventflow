# EventFlow

## Summary

EventFlow is a webhook pipeline I built to show how I handle the failures that make webhook integrations unreliable. It takes signed webhooks, stores each one in Postgres, processes it through an n8n workflow that scores the lead (with an LLM when a key is configured, with rules otherwise), and shows every event on a live dashboard. It is built around three failures. Duplicate deliveries: a sender that retries gets the same event back, never a second row, because a Postgres unique constraint backs a Redis fast path. A failing downstream: the worker retries with exponential backoff, then parks the event as a dead letter with every attempt's error and stack trace, and one click replays it. A crash mid-flight: an event stored but never queued is picked up by a sweeper. Everything runs locally from one `docker compose up`.

![The dashboard after a replay: four cards, the simulator and the live event log](docs/screenshots/01-dashboard-live.png)

## Try it in 30 seconds

> Live demo: **[LIVE DEMO URL: to be added after deployment]**
>
> Two-minute walkthrough: **[LOOM LINK: to be added after recording]**

You need Docker. From the repo root:

```sh
cp .env.example .env && docker compose up -d --build
```

The first build downloads images and compiles both apps, so it takes a few minutes; the 30 seconds are the clicks. Open http://localhost:3000 once `docker compose ps` shows `api` and `worker` healthy. Then:

1. Click **Valid**. A row appears as Pending and turns Succeeded, with the score n8n gave the lead.
2. Click **Downstream failure**. The workflow answers 500, the row goes through Retrying twice and ends Dead. Open it to see the dead letter and the stack trace of each attempt.
3. Click **Replay event** in that drawer. It goes back to Pending and ends Succeeded.

The `.env.example` values boot the stack in demo mode as they are. They are placeholders, not secrets: replace every `change-me` value before the stack is reachable from anywhere but your machine.

| Retrying | Dead letter with stack trace | After replay |
| --- | --- | --- |
| ![Row retrying](docs/screenshots/02-retrying.png) | ![Dead letter drawer](docs/screenshots/04-dead-letter-drawer.png) | ![Succeeded after replay](docs/screenshots/06-succeeded-drawer.png) |

## Architecture

```mermaid
flowchart LR
  sender["Webhook sender"] -- "POST /webhooks/:source<br/>HMAC-signed" --> api
  browser["Browser"] -- "page" --> web["web<br/>Next.js :3000"]
  browser -- "REST /api/*<br/>SSE /api/stream" --> api["api<br/>NestJS :3001"]
  api -- "SET NX idempotency key<br/>add job, publish update" --> redis[("Redis<br/>BullMQ queues, pub/sub,<br/>rate limits")]
  api -- "INSERT ... ON CONFLICT DO NOTHING" --> pg[("Postgres<br/>events, attempts,<br/>dead letters")]
  redis -- "jobs" --> worker["worker<br/>same image as api<br/>metrics :9100"]
  worker -- "status changes, attempts" --> pg
  worker -- "publish update" --> redis
  worker -- "POST /webhook/eventflow-enrich" --> n8n["n8n<br/>enrich workflow"]
  n8n -. "optional" .-> llm["LLM API"]
  n8n -. "optional" .-> slack["Slack"]
  migrate["migrate<br/>one-shot"] -. "prisma migrate deploy" .-> pg
  init["n8n-init<br/>one-shot"] -. "import and publish workflow" .-> n8n
```

One webhook from receipt to SUCCEEDED, including the retry and dead-letter path:

```mermaid
sequenceDiagram
  autonumber
  participant S as Sender
  participant A as api
  participant R as Redis
  participant P as Postgres
  participant W as worker
  participant N as n8n
  S->>A: POST /webhooks/demo (X-Signature, X-Timestamp)
  A->>A: verify HMAC over raw body, timestamp within 300 s
  A->>R: SET idem:demo:{key} {eventId} NX EX 86400
  alt key already exists
    A-->>S: 200 {eventId, status: duplicate}
  else new key
    A->>P: INSERT event PENDING (ON CONFLICT DO NOTHING)
    A->>R: add job {eventId}_{replayCount}
    A->>R: PUBLISH eventflow:updates
    A-->>S: 202 {eventId, status: accepted}
  end
  R->>W: job
  loop up to 3 attempts, backoff 2 s then 4 s
    W->>P: mark PROCESSING, attempt_count = attempt
    W->>N: POST enrich (timeout 10 s)
    alt 200 with a valid body
      N-->>W: {score, tier, summary, scoredBy, notified}
      W->>P: one transaction: SUCCEEDED, result, latency_ms, attempt row
    else timeout, network error, 5xx, 408, 429
      N-->>W: error
      W->>P: one transaction: FAILED attempt row (message, stack), RETRYING
    end
  end
  opt last attempt failed, or any other 4xx or a bad body
    W->>P: one transaction: DEAD and dead_letters row
    W->>R: park job on events-dlq
  end
  W->>R: PUBLISH every status change
  Note over A,W: POST /api/events/:id/replay moves DEAD to PENDING<br/>with replay_count + 1 and a new job id
```

The api and the worker are one Docker image with two entrypoints (`dist/main.js` and `dist/worker.js`). Postgres is the record of what happened; Redis carries the work and the live updates. The dashboard reads the API directly and keeps itself current from one server-sent events stream.

## Design decisions and trade-offs

**Postgres plus Redis for idempotency, instead of Redis alone.** Each webhook first tries `SET idem:{source}:{key} <eventId> NX EX 86400 GET` in Redis, then inserts into Postgres with `ON CONFLICT (source, idempotency_key) DO NOTHING`. Redis alone would be one round trip fewer, but a key can be lost: a failover to a replica that had not caught up, a restored snapshot, a flush, or a memory policy that evicts keys (this stack runs Redis with `noeviction`, but that is a setting, not a guarantee). When that happens Redis would let the duplicate through and the event would run twice. The unique constraint makes Postgres the guarantee and Redis the fast path that answers most duplicates without touching the database. If the insert fails for any other reason, the Redis key is deleted and the sender gets a 500, so its retry is not mistaken for a duplicate. The cost is a second store on the hot path and four failure rules to get right, each of which has its own test.

**A sweeper, instead of a transactional outbox.** The API inserts the row, then adds the job. If the process dies between the two, the row is stored but nothing will process it. An outbox would write the job intent in the same transaction and relay it from Postgres. I chose a sweeper instead: every 30 seconds it re-adds PENDING events older than 30 seconds under their existing job id, and BullMQ ignores the add when that job still exists. It is one scheduled job instead of an outbox table and a relay process. The cost is latency and one blind spot. An orphaned event waits 30 to 60 seconds, and an event whose job is sitting in BullMQ's failed set (every attempt failed before the row reached PROCESSING) is not recovered, because BullMQ keeps the id. An outbox is the first item under "What I would do next".

**Dead letters on top of BullMQ.** BullMQ has retries and a failed set but no dead-letter queue. I keep the dead letter in Postgres (`dead_letters`, with reason, message, stack and attempts made), set the event to DEAD, and park the job on a second queue, `events-dlq`, that has no consumer. The dashboard reads Postgres; the parking queue keeps the job visible to BullMQ tooling. The alternative was a separate broker with native dead-lettering, which would mean another service to run for one feature. The cost is that DEAD is state I maintain myself: a replay has to update the row, stamp `replayed_at`, remove the parked job and enqueue under a new id, and it does all of that conditionally so two simultaneous replays give one 202 and one 409.

**At-least-once delivery, and the risk of a double notification.** A job can run twice: a retry after a timeout where n8n did finish, or a stalled job that BullMQ hands to another worker. Exactly-once across an HTTP call is not available, so I chose at-least-once and made it visible: n8n receives the `eventId`, the attempt number and the replay count with every call. The worker skips an event that is already SUCCEEDED and a job that belongs to an older replay. The cost is real: the workflow does not deduplicate yet, so a timeout after n8n posted to Slack can post the same hot lead twice. Deduplication inside the workflow is on the list below.

**Writing DEAD inside the processor, instead of in a failed-job listener.** On the final failure the processor itself writes DEAD and the dead letter in one transaction, parks the job, then throws BullMQ's `UnrecoverableError`. A `failed` event listener is the usual place for this, but it runs after BullMQ has already recorded the failure, and if the worker dies in between, the event stays RETRYING forever with no job left to move it. Inside the processor, the status change and the attempt row commit together or not at all. The cost is that the processor has to know which attempt is the last one, so I pinned down how BullMQ counts `attemptsMade` in a test ([bullmq-semantics.spec.ts](apps/api/test/bullmq-semantics.spec.ts)).

**Server-sent events, instead of polling or WebSockets.** The dashboard only receives: row changes and stats. SSE is one long HTTP response that the browser's `EventSource` reconnects by itself, and it goes through proxies as ordinary HTTP. Polling would either lag or hit the stats query constantly. WebSockets would add a protocol upgrade and a two-way channel I do not need. Each API process holds one Redis subscriber and fans messages out to its clients, and stats messages are throttled to one per second. The cost: a client that reconnects has missed whatever happened in between, so the dashboard refetches its first page, the stats and the open drawer on every reconnect; and the number of open streams is capped (`STREAM_MAX_CLIENTS`), above which the stream answers 503.

**One image with two entrypoints for the API and the worker.** Both processes share the code that matters most: the Prisma schema, the queue constants, the status transitions. Building them as one image means they cannot drift apart in a deployment. Compose runs `node dist/main.js` for one and `node dist/worker.js` for the other. Separate packages would give smaller images and independent releases. The cost is that the worker image carries the HTTP code it never uses, and both scale as the same artifact.

**n8n for the AI step, instead of application code.** The scoring, the LLM call and the Slack post live in an n8n workflow behind a small HTTP contract: `{eventId, source, eventType, payload, attempt, replayCount}` in, `{score, tier, summary, scoredBy, notified}` out. Someone who does not write TypeScript can change the prompt, the rules or the notification in the n8n editor, and the worker keeps doing retries, timeouts and dead letters. The LLM call has a 5 second timeout and falls back to rules on any error, so a provider outage lowers the quality of the score instead of failing the event. The cost is another service to run and keep in sync with the repo: the workflow JSON is imported and published by the n8n-init one-shot on every boot, so the file in git is what runs.

## Failure modes

The integration tests run the api and the worker in-process against the compose Postgres and Redis, with n8n replaced by a stub. The e2e tests run against the whole Docker stack with the real n8n workflow.

| What breaks | What the system does | Test that proves it |
| --- | --- | --- |
| The sender delivers the same webhook twice | 202 the first time, 200 with the same event id after that; one row | [ingestion.e2e-spec.ts](apps/api/test/ingestion.e2e-spec.ts) "the same request twice...", [webhooks.spec.ts](apps/api/test/webhooks.spec.ts) "answers the same idempotency key 202 then 200..." |
| 50 copies of one delivery arrive at once | One 202, 49 responses of 200, one row, one job processed once | [ingestion.e2e-spec.ts](apps/api/test/ingestion.e2e-spec.ts) "50 identical requests at once..." |
| The Redis idempotency key was lost | The unique constraint catches it: 200 duplicate, no second row | [webhooks.spec.ts](apps/api/test/webhooks.spec.ts) "still answers 200 duplicate when the Redis key was lost..." |
| The Postgres insert fails | 500 so the sender retries, and the Redis key is deleted so the retry is not treated as a duplicate | [webhooks.spec.ts](apps/api/test/webhooks.spec.ts) "returns 500 and deletes the Redis key when the Postgres insert throws" |
| Enqueue fails after the insert | Still 202; the row stays PENDING for the sweeper | [webhooks.spec.ts](apps/api/test/webhooks.spec.ts) "returns 202 and keeps the row PENDING when enqueue throws" |
| The process dies between insert and enqueue | The sweeper re-adds the event under its job id and it is processed | [recovery.e2e-spec.ts](apps/api/test/recovery.e2e-spec.ts) "a PENDING row with no job...", [worker.spec.ts](apps/api/test/worker.spec.ts) "sweeper: a PENDING row with no job..." |
| n8n answers 500 every time | Three attempts with backoff, then DEAD with a MAX_ATTEMPTS dead letter and the stack of each attempt; Replay succeeds | [recovery.e2e-spec.ts](apps/api/test/recovery.e2e-spec.ts) "downstream_failure reaches DEAD...", [worker.spec.ts](apps/api/test/worker.spec.ts) "500 three times..." |
| n8n fails twice, then recovers | SUCCEEDED on the third attempt | [worker.spec.ts](apps/api/test/worker.spec.ts) "500 twice, then 200..." |
| n8n hangs | The 10 s timeout aborts the call and the attempt is retried | [worker.spec.ts](apps/api/test/worker.spec.ts) "a stub that hangs past N8N_TIMEOUT_MS is retryable" |
| n8n is down (connection refused) | Retryable, same path as a 500 | [n8n.client.spec.ts](apps/api/src/n8n/n8n.client.spec.ts) "treats a refused connection as retryable" |
| n8n answers 400, or 200 with a body that breaks the contract | DEAD after one attempt, reason UNRECOVERABLE; retrying would get the same answer | [worker.spec.ts](apps/api/test/worker.spec.ts) "400: DEAD after one attempt..." and "200 with a body that breaks the contract..." |
| A job runs for an event that already succeeded | Nothing happens; n8n is not called | [worker.spec.ts](apps/api/test/worker.spec.ts) "a job for an event that is already SUCCEEDED..." |
| Two people click Replay at the same time | One 202, one 409 | [worker.spec.ts](apps/api/test/worker.spec.ts) "two simultaneous replays give one 202 and one 409" |
| The worker is stopped during a job | It stops taking jobs, finishes the active one, then closes its connections | [worker.spec.ts](apps/api/test/worker.spec.ts) "shutdown: stopping the worker during a slow job lets that job finish" |
| Bad signature, stale timestamp, unknown source, oversized body | 401, 401, 404, 413; nothing stored | [security.e2e-spec.ts](apps/api/test/security.e2e-spec.ts), [webhooks.spec.ts](apps/api/test/webhooks.spec.ts) |
| A dashboard client disconnects, or too many connect | Its slot and subscription are released; above the cap the stream answers 503 | [stream.spec.ts](apps/api/test/stream.spec.ts) "releases the client..." and "answers 503 above STREAM_MAX_CLIENTS..." |

## Measured results

Everything below was run on one machine: an Apple M1 Pro (8 cores, 16 GB) on macOS 26.5.2, with Docker Desktop 29.5.2 giving its VM 8 CPUs and 7.75 GB. The whole stack ran in Docker from `docker compose up -d --build` with `LOG_LEVEL=info`, so every request also wrote JSON log lines. The clients ran on the host under Node 24.24.0 and reached the containers through Docker Desktop's port forwarding, which is included in every number.

**Ingestion throughput** (`pnpm load-test --duration 20 --connections 50`, [scripts/load-test.mjs](scripts/load-test.mjs)). autocannon 9.0.0 keeps 50 connections busy for 20 seconds, pipelining 1. Every request has a unique, correctly signed body, so each one is a new event that goes through the whole ingestion path: signature check, Redis `SET NX`, Postgres insert, enqueue, publish. The worker is paused for the run, so this measures ingestion, not n8n. The script deletes the run's events, jobs and keys afterwards.

| | Run 1 | Run 2, straight after |
| --- | --- | --- |
| Requests | 36,740, all 202, no errors or timeouts | 37,893, all 202, no errors or timeouts |
| Throughput | 1,834.2 requests/s | 1,889.9 requests/s |
| p50 | 22.71 ms | 21.97 ms |
| p95 | 54.27 ms | 48.50 ms |
| p99 | 83.52 ms | 112.39 ms |
| max | 646.99 ms | 326.50 ms |

Percentiles are nearest-rank over every client-side response time.

**Webhook received to SUCCEEDED** (`node scripts/measure-latency.mjs --count 200 --rate 10`, [scripts/measure-latency.mjs](scripts/measure-latency.mjs)). The script sends 200 signed webhooks at a steady 10 per second through the running stack, waits until all 200 are SUCCEEDED, and then reads `events.latency_ms` (the worker writes `completed_at - received_at`) for exactly those 200 rows, chosen by an idempotency-key prefix unique to the run. Nothing else was writing to the stack. The worker ran with its default concurrency of 5, n8n scored with rules (no LLM key), and the stack had already run the e2e suite four times. I ran three batches back to back:

| Batch (200 events each) | p50 | p95 | p99 | max | worker attempt p50 / p95 |
| --- | --- | --- | --- | --- | --- |
| 1 | 36 ms | 455 ms | 721 ms | 799 ms | 33 ms / 400 ms |
| 2 | 32 ms | 85 ms | 121 ms | 198 ms | 29 ms / 80 ms |
| 3 | 30 ms | 68 ms | 534 ms | 642 ms | 27 ms / 63 ms |

All 600 events succeeded on their first attempt. The last column is `event_attempts.duration_ms`: the worker's attempt from picking up the job to the end, which is a status update in Postgres plus the call to n8n. In every batch the median time from receipt to the worker picking the job up was 2 ms, so nearly all of the latency is that attempt. The tail moves between batches because n8n's response time does. The same is visible under more load: one batch of 200 at 20 per second, sent a few minutes after this stack was booted, had a p50 of 3,449 ms and a p95 of 5,095 ms, because the attempts slowed down and jobs waited in the queue. The time goes into the attempt, not into ingestion or the queue. I have not profiled the split inside the attempt, but it is one indexed Postgres update and one HTTP call, and the n8n instance runs untuned on SQLite with its defaults, so n8n is where I would look first.

The dashboard's p95 card is a different number: it covers every event received in the last 24 hours, so a replayed event, whose latency includes the time it spent dead, counts too.

## Observability

The api serves Prometheus metrics on `GET /metrics` and the worker on `GET :9100/metrics`, each with Node's default process metrics next to these:

| Metric | Where | Labels |
| --- | --- | --- |
| `eventflow_webhooks_received_total` | api | `source`, `outcome` (accepted, duplicate, rejected, error) |
| `eventflow_ingest_duration_seconds` | api | `source`, `outcome` |
| `eventflow_jobs_total` | worker | `outcome` (succeeded, retried, dead), one per attempt |
| `eventflow_job_duration_seconds` | worker | `outcome` |
| `eventflow_queue_depth` | worker | `state` (waiting, active, delayed, failed), read from Redis on every scrape |
| `eventflow_dead_letters_total` | worker | none |

Both processes log one JSON line per call with pino. Every line carries the service name, and request lines carry the request id (`X-Request-Id`, generated when absent and returned in the response) and the event id as soon as it exists. This is a real line from the api container, for a webhook accepted during the e2e run:

```json
{"level":30,"time":1798549445352,"service":"eventflow-api","req":{"id":"ae980827-f236-4682-8196-b56aa561461b","method":"POST","url":"/webhooks/demo"},"eventId":"fecc32bf-b24d-4233-8848-bf4fba923d3c","res":{"statusCode":202},"responseTime":62,"msg":"request completed"}
```

Health: `GET /health` (liveness) and `GET /health/ready` (Postgres and Redis, 503 if either is down) on the api, `GET :9100/health` on the worker. Compose uses them as healthchecks.

What Grafana would add: the metrics are there, but nothing graphs or alerts on them yet. The first dashboard I would build shows ingest rate by outcome, ingest p95, queue depth by state and dead letters per hour, with an alert on dead letters and on queue depth that keeps growing. That needs Prometheus and Grafana as an optional compose profile scraping the two `/metrics` endpoints.

## Running it

**Prerequisites:** Docker with Compose v2 for the stack. For development and tests on the host: Node 24 (`.nvmrc`) and pnpm 12 through corepack (`corepack enable pnpm`; the version is pinned in `package.json`).

**Environment.** Every setting is in `.env` (`cp .env.example .env`); compose reads it, and so do the scripts and tests on the host.

| Variable | Default in `.env.example` | What it does |
| --- | --- | --- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | `eventflow`, placeholder, `eventflow` | Postgres credentials and database |
| `POSTGRES_PORT`, `REDIS_PORT`, `API_PORT`, `WORKER_METRICS_PORT`, `N8N_PORT`, `WEB_PORT` | 5432, 6379, 3001, 9100, 5678, 3000 | Host ports |
| `DATABASE_URL`, `REDIS_URL`, `N8N_URL` | localhost URLs | For tools on the host; inside compose the services use service names |
| `TEST_DATABASE_URL`, `TEST_REDIS_URL` | `eventflow_test`, Redis db 1 | Integration tests only; must end in `_test` and must not be db 0 |
| `DEMO_MODE` | `true` | `true`: Simulate and Replay are public and rate-limited. `false`: both need `Authorization: Bearer ADMIN_TOKEN` |
| `ADMIN_TOKEN` | placeholder | Bearer token for Replay and Simulate when `DEMO_MODE=false` (16+ characters) |
| `WEBHOOK_SECRET_DEMO`, `WEBHOOK_SECRET_CRM` | placeholders | HMAC secret per source (16+ characters) |
| `LOG_LEVEL` | `info` | pino level for the api and the worker |
| `WORKER_CONCURRENCY` | 5 | Jobs one worker runs at once |
| `BACKOFF_BASE_MS` | 2000 | Base of the exponential retry backoff |
| `STREAM_MAX_CLIENTS` | 200 | Open `/api/stream` connections per api process |
| `SIMULATE_DAILY_CAP` | 500 | Simulate calls per UTC day, all callers together (demo mode) |
| `N8N_SHARED_SECRET` | placeholder | Sent by the worker as `X-EventFlow-Secret`, checked by the workflow (16+ characters) |
| `N8N_TIMEOUT_MS` | 10000 | Deadline for one call to n8n |
| `N8N_ENCRYPTION_KEY` | placeholder | Encrypts n8n's stored credentials |
| `GENERIC_TIMEZONE` | `UTC` | n8n timezone |
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` | empty, OpenAI, `gpt-4o-mini` | Optional OpenAI-compatible scoring. Empty key: rules only |
| `SLACK_WEBHOOK_URL` | empty | Optional: post hot leads to Slack |
| `WEB_ORIGIN` | `http://localhost:3000` | Origin allowed by the api's CORS policy |
| `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_REPO_URL` | `http://localhost:3001`, a placeholder | Baked into the web build; rebuild web after changing them |

**Commands** (repo root):

| Command | What it does |
| --- | --- |
| `docker compose up -d --build` | Build and start the whole stack |
| `docker compose down` / `docker compose down -v` | Stop, keeping the data / deleting it |
| `pnpm install` | Install, build the shared package, generate the Prisma client |
| `docker compose up -d postgres redis && pnpm dev` | api, web and the shared package in watch mode on the host |
| `pnpm --filter @eventflow/api dev:worker` | The worker in watch mode |
| `pnpm typecheck`, `pnpm lint` | Every package |
| `pnpm test` | Unit and integration tests (Jest in the api, Vitest in web); needs Postgres and Redis from compose |
| `pnpm --filter @eventflow/api test:e2e` | The e2e suite against the running stack (`docker compose up -d --build` first) |
| `pnpm load-test` | The load test in "Measured results" |
| `node scripts/measure-latency.mjs` | The received-to-SUCCEEDED measurement in "Measured results" |
| `scripts/send-webhook.sh [--simulate-fail]` | Sign one sample webhook with openssl and send it with curl |

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs typecheck, lint, the unit and integration tests against Postgres and Redis service containers and a build of both apps in one job, and the e2e suite against the Docker stack, booted from `.env.example`, in another.

## What I would do next

- **A transactional outbox.** Write the job intent in the same transaction as the event and relay it from Postgres. It removes the sweeper's 30 to 60 second delay for orphaned events and the failed-set blind spot described above.
- **Per-tenant secrets in the database.** Sources and their signing secrets are environment variables today, so adding a sender means a redeploy. A `sources` table with encrypted secrets and rotation (two valid secrets during the switch) would make it a data change.
- **Grafana dashboards.** Prometheus and Grafana as an optional compose profile, with the dashboard and alerts described under Observability.
- **Deduplication inside the n8n workflow.** Record each `eventId` the workflow has notified about and skip the Slack post the second time, so at-least-once delivery cannot produce a double notification.

More detail: [docs/SPEC.md](docs/SPEC.md) is the specification the build followed, and [docs/loom-script.md](docs/loom-script.md) is the script for the walkthrough video.
