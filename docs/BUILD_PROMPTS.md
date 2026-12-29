# EventFlow — Claude Code build prompts

29 Dec 2026 · @Muneeb

## How to use

Run one prompt per fresh Claude Code session, in order, from the repo root. Each prompt ends with a gate: a list of commands that must all pass before the next prompt starts.

1. Create an empty folder named `eventflow`, run `git init`, and open Claude Code there.
2. Paste Prompt 1. It writes `docs/SPEC.md` and `CLAUDE.md`, which every later session reads, so the later prompts stay short.
3. When a gate passes, commit, then start a new session for the next prompt.
4. When a gate fails, stay in the same session and paste the failing output back. Do not move on with a red gate.

Before Prompt 1, have Docker Desktop running and Node 24 with pnpm installed. An LLM API key is optional; the AI step falls back to rules without one.

## Locked decisions

EventFlow is built local-first with a demo-mode switch, so the same Compose stack can go on a public server later without code changes.

| Area | Decision |
| --- | --- |
| Live demo | `DEMO_MODE=true` opens Simulate and Replay to anyone, behind rate limits. `DEMO_MODE=false` requires an admin token for both. |
| AI step | n8n calls an OpenAI-compatible chat endpoint when `LLM_API_KEY` is set, and falls back to a rule-based score when it is not. Same response shape either way. |
| ORM | Prisma 7 |
| Dashboard updates | Server-sent events, fed by Redis pub/sub from the API and the worker |
| Observability | JSON logs tagged with the event ID, plus Prometheus `/metrics` on the API and the worker. Grafana comes later. |
| Idempotency | The Postgres unique constraint is the truth. Redis `SET NX` is the fast path. |
| Dead letters | A `dead_letters` table plus a parking queue, because BullMQ has no built-in dead-letter queue |
| Delivery guarantee | At-least-once to n8n, stated openly in the README |

### Version notes the prompts account for

Checked on 29 December 2026. All three tools changed in ways that break older tutorials.

| Tool | What changed | Source |
| --- | --- | --- |
| n8n 3.x | Stable from 3.4.1 (26 November 2026) and Docker-only for self-hosting. A CLI import leaves the workflow unpublished; `publish:workflow` replaces the deprecated `update:workflow --active`. | [3.0 breaking changes](https://docs.n8n.io/changelog/v30-breaking-changes.md), [CLI commands](https://docs.n8n.io/hosting/cli-commands.md) |
| BullMQ 6.x | The old repeatable-job API is gone; job schedulers replace it. Custom job IDs cannot contain a colon, and a failed job that is still kept blocks re-adding the same ID. | [v5 to v6 migration](https://docs.bullmq.io/guide/migrations/migrate-from-v5-to-v6), [Job IDs](https://docs.bullmq.io/guide/jobs/job-ids) |
| Prisma 7 | A driver adapter (`@prisma/adapter-pg`) is required, the client is generated into `src/generated/prisma`, and the NestJS guide uses ESM imports. | [Prisma 7 NestJS guide](https://www.prisma.io/docs/guides/v7/frameworks/nestjs) |

For NestJS and Next.js, each prompt tells Claude Code to install the current stable release and follow that version’s docs instead of working from memory.

## Prompt 1: Infrastructure, database and n8n

This prompt carries the full spec and has Claude Code save it to the repo, so it is the longest of the five. It ends with the whole stack booting from one command and the n8n workflow answering a curl.

```text
You are building session 1 of 5 for EventFlow, a fault-tolerant webhook ingestion and AI automation engine. It is a portfolio project, so reviewers will read the code. This session covers the monorepo, Docker infrastructure, the database, and a working n8n workflow. Do not build API routes, worker logic or dashboard UI yet.

GROUND RULES (these apply to every later session; copy them into CLAUDE.md)
- Install the current stable release of every dependency and pin exact versions. Before using an API from NestJS, BullMQ, Prisma, n8n or Next.js, read the docs for the version you installed. Do not work from memory: all of these changed a lot in the last year.
- Do not weaken the spec to make a check pass. If something cannot work as specified, stop and tell me what you found.
- No secrets in git. Every setting goes through .env, with a complete .env.example.
- Finish by running every command in the GATE section and showing me the real output.

STEP 1: Write docs/SPEC.md
Save the spec below to docs/SPEC.md as clean Markdown. It is the source of truth for all five sessions.

=== SPEC START ===

PRODUCT
EventFlow receives signed webhooks, stores them, processes each one through an n8n workflow with retries, parks permanent failures as dead letters, and shows everything on a live dashboard with one-click replay.

SERVICES (docker compose)
- postgres
- redis (append-only file on, maxmemory-policy noeviction)
- n8n, plus a one-shot n8n-init that imports and publishes the workflow
- migrate (one-shot, applies database migrations)
- api (NestJS HTTP server, port 3001)
- worker (same image as api, different entrypoint, metrics on port 9100)
- web (Next.js, port 3000)

FOLDERS
- apps/api: src/main.ts, src/worker.ts, and modules webhooks, queue, n8n, events, stats, stream, simulate, health, metrics, common. Also prisma/ and test/.
- apps/web: Next.js dashboard
- packages/shared: API types and validation schemas used by both apps
- n8n/workflows/eventflow-enrich.json
- docker/, scripts/, docs/

DATABASE (PostgreSQL)
Enum event_status: PENDING, PROCESSING, RETRYING, SUCCEEDED, DEAD

Table events
- id uuid primary key (generated by the app, not the database)
- source text not null
- idempotency_key text not null
- event_type text
- payload jsonb not null
- status event_status not null default PENDING
- attempt_count int not null default 0
- replay_count int not null default 0
- result jsonb
- last_error text
- latency_ms int (received to completed)
- received_at timestamptz not null default now()
- completed_at timestamptz
- unique (source, idempotency_key)
- indexes: (received_at desc), (status, received_at desc), (source, received_at desc)

Table event_attempts
- id bigserial primary key
- event_id uuid not null, references events(id) on delete cascade
- replay_no int not null
- attempt_no int not null
- outcome text not null, check in (SUCCEEDED, FAILED)
- http_status int
- error_message text
- error_stack text
- duration_ms int not null
- started_at timestamptz not null
- unique (event_id, replay_no, attempt_no)

Table dead_letters
- id uuid primary key default gen_random_uuid()
- event_id uuid not null, references events(id) on delete cascade
- reason text not null, check in (MAX_ATTEMPTS, UNRECOVERABLE)
- error_message text not null
- error_stack text
- attempts_made int not null
- failed_at timestamptz not null default now()
- replayed_at timestamptz
- index (event_id)

REDIS
- idem:{source}:{key} holds the event id. Written with SET NX EX 86400.
- Queue events: job id is {eventId}_{replayCount} (no colons). 3 attempts, exponential backoff from BACKOFF_BASE_MS (default 2000).
- Queue events-dlq: parking queue for dead events. No consumer.
- Queue maintenance: job schedulers for the sweeper (every 30s) and demo cleanup (daily).
- Pub/sub channel eventflow:updates: one JSON message per event status change.
- rl:{action}:{ip}: rate-limit counters used in demo mode.

INGESTION: POST /webhooks/:source
- Headers: X-Signature: sha256=<hex>, X-Timestamp: <unix seconds>, optional X-Idempotency-Key.
- Signature is HMAC-SHA256 of the string {timestamp}.{rawBody} with the secret for that source. Compute it over the raw request bytes and compare in constant time. Reject timestamps more than 300 seconds off.
- Secrets come from env WEBHOOK_SECRET_<SOURCE>. Sources: demo and crm. Unknown source returns 404.
- Idempotency key: the header, else payload.id, else the sha256 of the raw body.
- Flow: verify signature, generate event id, Redis SET NX, Postgres insert that skips on conflict, enqueue, publish update, respond.
- Responses: 202 {eventId, status: accepted}. 200 {eventId, status: duplicate}. 401 bad or stale signature. 404 unknown source. 400 invalid JSON. 413 body over 256 KB.
- Failure rules:
  - Redis says the key exists: return 200 with the stored event id.
  - The insert hits the unique constraint (the Redis key was lost): return 200 duplicate.
  - The insert throws for another reason: delete the Redis key and return 500 so the sender retries.
  - Enqueue throws after the insert succeeded: still return 202. The sweeper enqueues it.

WORKER
- For each job: load the event. If it is already SUCCEEDED, return without doing anything.
- Mark PROCESSING, then POST to n8n with a timeout of N8N_TIMEOUT_MS (default 10000).
- Success: validate the response body. In one transaction set SUCCEEDED, result, latency_ms, completed_at and insert the attempt row.
- Failure: insert an attempt row with the error message and stack. Timeouts, network errors, 5xx, 408 and 429 are retryable. Any other 4xx, or a response body that fails validation, is unrecoverable.
- Final failure (unrecoverable, or the last attempt): inside the processor and in one transaction, set DEAD and insert the dead_letters row, then add the event to events-dlq. Otherwise set RETRYING.
- Every status change publishes to eventflow:updates.
- Sweeper: every 30s, re-add PENDING events older than 30s using their existing job id.
- Shutdown: on SIGTERM stop taking jobs, finish the active ones, close connections. Compose stop_grace_period is 30s.

N8N CONTRACT
- POST {N8N_URL}/webhook/eventflow-enrich with header X-EventFlow-Secret.
- Request body: {eventId, source, eventType, payload, attempt, replayCount}
- Response 200: {score: 0 to 100, tier: hot | warm | cold, summary: string, scoredBy: llm | rules, notified: boolean}
- Demo failure: when payload._simulate is fail_until_replay and replayCount is 0, respond 500. The worker strips _simulate when DEMO_MODE is false.

DASHBOARD API (prefix /api)
- GET /api/stats?window=24h returns {total, succeeded, dead, successRate, queue: {waiting, active, delayed}, dlqCount, p95LatencyMs}
- GET /api/events?status=&source=&q=&cursor=&limit= returns {items, nextCursor}, newest first
- GET /api/events/:id returns the event with its attempts and dead letter
- POST /api/events/:id/replay returns 202, or 409 unless the status is DEAD
- POST /api/simulate with {scenario: valid | duplicate | downstream_failure}. The server builds a fake lead payload, signs it, calls the real ingestion endpoint over HTTP and returns what came back.
- GET /api/stream is a server-sent events stream: an event message when one event row changes, a stats message at most once per second, and a heartbeat comment every 15s.
- GET /health, GET /health/ready, GET /metrics
- Access: reads are public. Replay and simulate are public but rate-limited when DEMO_MODE is true, and need Authorization: Bearer ADMIN_TOKEN when it is false.
- Replay: conditional update from DEAD to PENDING with replay_count + 1 and attempt_count 0, stamp dead_letters.replayed_at, remove the job from events-dlq, enqueue under the new job id.

DELIVERY GUARANTEE
At-least-once. A retry after a timeout can run the n8n workflow twice for one event. n8n receives the eventId so a workflow can dedupe on it.

=== SPEC END ===

STEP 2: CLAUDE.md
Create CLAUDE.md with: the ground rules above, a pointer to docs/SPEC.md, the pnpm and docker commands as you add them, and a Progress Log section. At the end of this session, add an entry listing what was built, the exact versions installed, and anything that differs from the spec.

STEP 3: Monorepo
- pnpm workspaces with apps/api, apps/web and packages/shared. Strict TypeScript everywhere.
- apps/api: NestJS scaffold with two entrypoints, src/main.ts (HTTP on 3001) and src/worker.ts (no HTTP routes yet). For now only GET /health, returning {status: ok}.
- apps/web: Next.js App Router with Tailwind and shadcn/ui set up, and a placeholder page.
- Root scripts: dev, build, lint, typecheck, test.

STEP 4: Docker Compose
- One command must bring up everything: docker compose up --build.
- Services exactly as listed in the spec, with healthchecks on postgres, redis, n8n and api, and depends_on conditions so they start in the right order.
- Pin image tags. For n8n use a specific stable 3.x tag, not latest.
- Each Node container runs node directly as its main process, not through pnpm or npm, so SIGTERM reaches the app.

STEP 5: Database
- Set up Prisma following the current Prisma guide for NestJS and PostgreSQL. Prisma 7 needs a driver adapter and generates the client into the source tree, so do not copy an older setup.
- Model the three tables with the exact table and column names from the spec (snake_case in the database, mapped in the Prisma schema).
- Create the first migration. Add the check constraints with raw SQL inside the migration, since the Prisma schema cannot express them.
- The migrate service runs prisma migrate deploy and exits 0.
- Add a PrismaService under src/common.

STEP 6: n8n workflow
- Create n8n/workflows/eventflow-enrich.json with a fixed workflow id.
- Flow: Webhook node (POST, path eventflow-enrich, replies through a Respond to Webhook node), then check that X-EventFlow-Secret equals N8N_SHARED_SECRET (respond 401 if not), then the demo-failure check from the spec (respond 500), then a Code node that scores the lead with simple rules, then respond 200 with the contract body, scoredBy rules and notified false.
- Scoring rules: start at 30. Add 25 for a business email domain, 20 for company size above 50, 15 for a stated budget, 10 if the message mentions buying intent. Tier is hot at 70 and above, warm from 40 to 69, cold below 40.
- n8n-init imports the workflow with the n8n CLI and publishes it, and is safe to run on every boot. Read the CLI docs for your pinned version first: import leaves a workflow unpublished, and publish:workflow is the current command.
- Reading environment variables from inside a workflow is restricted by default in recent n8n. Check the docs and choose the simplest way to get the shared secret into the workflow that needs no clicks in the n8n UI.
- n8n can keep its own data in SQLite on a named volume.
- If a hand-written workflow file will not import or run after a few attempts, stop and tell me. I can build it in the n8n UI and export it.

GATE (run all, show output)
1. pnpm install && pnpm -r typecheck && pnpm -r lint
2. docker compose down -v && docker compose up -d --build, then docker compose ps. Long-running services are healthy; migrate and n8n-init exited 0.
3. docker compose exec postgres psql -U eventflow -d eventflow -c '\dt' lists events, event_attempts and dead_letters. Then -c '\d events' shows the unique constraint on (source, idempotency_key).
4. docker compose exec redis redis-cli config get maxmemory-policy returns noeviction.
5. curl -s localhost:3001/health returns status ok. curl -s -o /dev/null -w '%{http_code}' localhost:3000 returns 200.
6. POST a sample lead to localhost:5678/webhook/eventflow-enrich with the correct secret header. Expect 200 and a body matching the contract.
7. Same request with a wrong secret. Expect 401.
8. Same request with payload._simulate set to fail_until_replay and replayCount 0. Expect 500. With replayCount 1, expect 200.
9. docker compose down && docker compose up -d (keep volumes). Step 6 passes again with no manual action in the n8n UI.

When the gate is green, update the Progress Log and summarise what you built. Do not commit; I will.
```

## Prompt 2: Ingestion and idempotency

This prompt builds the signed webhook endpoint and proves the duplicate handling with a 20-request concurrency test. It also produces the real latency number for the README.

```text
You are building session 2 of 5 for EventFlow. Read CLAUDE.md and docs/SPEC.md first, then check the Progress Log for anything that differs from the spec. Session 1 built the monorepo, the Docker stack, the database and the n8n workflow. This session builds webhook ingestion and idempotency in apps/api. Do not build job processing or the dashboard yet.

The ground rules in CLAUDE.md apply: read the docs for the installed versions, do not weaken the spec, show real gate output.

BUILD
1. Config: typed, validated environment config that fails at boot on a missing or invalid value. Add every new variable to .env.example.
2. Logging: structured JSON logs. Every log line for a request carries the eventId once one exists.
3. Raw body: enable raw body access so the signature is computed on the exact bytes received. Limit 256 KB, 413 above it.
4. HMAC guard, per the INGESTION section of the spec. Use a constant-time comparison. A stale timestamp and a bad signature both return 401 with the same body, so a caller cannot tell which check failed.
5. Idempotency service: Redis SET NX with a 24 hour expiry that stores the event id, then a Postgres insert that skips on the unique conflict. Follow the four failure rules in the spec exactly.
6. Queue producer: register the events queue with BullMQ. Add each job with id {eventId}_{replayCount}, 3 attempts, and exponential backoff from BACKOFF_BASE_MS. There is no processor yet, so jobs should sit in waiting.
7. Publisher: publish a JSON message to eventflow:updates when an event is created. Define the message type in packages/shared.
8. Controller: POST /webhooks/:source, wiring the above in the order the spec gives.
9. Health: GET /health (process is up) and GET /health/ready (Postgres and Redis reachable).
10. Metrics: GET /metrics in Prometheus format, with a counter eventflow_webhooks_received_total labelled by source and outcome (accepted, duplicate, rejected) and a histogram eventflow_ingest_duration_seconds.
11. scripts/send-webhook.sh: signs and sends a webhook using curl and openssl. Flags for source, idempotency key, and a bad-signature mode.
12. scripts/load-test: sends unique, correctly signed webhooks and prints p50, p95 and p99 latency. autocannon is fine.

TESTS (Jest and Supertest, against real Postgres and Redis from Docker, on a separate test database and Redis db index)
- A valid signature returns 202, writes one PENDING row and leaves one waiting job.
- A wrong signature returns 401. A timestamp 10 minutes old returns 401. Neither writes a row.
- An unknown source returns 404. Malformed JSON returns 400.
- The same idempotency key twice returns 202 then 200 with the same eventId, one row, one job.
- 20 identical requests sent concurrently give exactly one 202 and nineteen 200s, one row, one job.
- With the Redis key deleted between two identical requests, the second still returns 200 duplicate and there is one row.
- With the Postgres insert forced to throw, the response is 500 and the Redis key is gone.
- With enqueue forced to throw, the response is 202 and the row is PENDING.
- With no X-Idempotency-Key, payload.id is used. With neither, the body hash is used.

GATE (run all, show output)
1. pnpm -r typecheck && pnpm -r lint
2. The api package's test suite, all green.
3. docker compose up -d --build, then scripts/send-webhook.sh for source demo returns 202 and an eventId.
4. The same command again with the same idempotency key returns 200 duplicate and the same eventId.
5. The bad-signature mode returns 401.
6. In psql, select status, count(*) from events group by status shows the rows you expect.
7. curl -s localhost:3001/metrics | grep eventflow_webhooks_received_total shows accepted, duplicate and rejected counts.
8. Run the load test for 20 seconds at 50 connections and paste the latency table. Record the measured p95 in the Progress Log. Do not round it down and do not state a target as a result.

Update the Progress Log and summarise. Do not commit; I will.
```

## Prompt 3: Worker, n8n bridge and dead letters

This prompt makes events flow end to end: retries with backoff, dead letters with stack traces, replay, the sweeper, and the LLM branch in n8n. Its gate includes a real outage, stopping the n8n container and recovering by replay.

```text
You are building session 3 of 5 for EventFlow. Read CLAUDE.md and docs/SPEC.md first, then the Progress Log. Sessions 1 and 2 built the stack and webhook ingestion, and jobs currently sit untouched in the events queue. This session builds the worker, the n8n bridge, dead letters, the sweeper, replay, and the AI branch of the n8n workflow. No dashboard UI yet.

The ground rules in CLAUDE.md apply.

READ FIRST
The BullMQ docs for the installed version: workers, retrying failing jobs, unrecoverable errors, stalled jobs, job schedulers, job ids and graceful shutdown. Confirm with a small test how attemptsMade counts inside the processor on the first run. Do not assume.

BUILD: WORKER (src/worker.ts, runs as its own container)
1. n8n client: POST to the n8n webhook with the shared secret and a hard timeout of N8N_TIMEOUT_MS. Validate the response against the contract schema in packages/shared. Classify each failure as retryable or unrecoverable per the spec.
2. Processor for the events queue, concurrency from WORKER_CONCURRENCY (default 5). Follow the WORKER section of the spec step by step. The parts that are easy to get wrong:
   - A job for an event that is already SUCCEEDED does nothing.
   - The DEAD status and the dead_letters row are written in one transaction inside the processor, before rethrowing. Not in a failed-event listener.
   - An unrecoverable error skips the remaining attempts.
   - Attempt rows record replay_no, attempt_no, outcome, http status, message, the full stack and the duration.
   - When DEMO_MODE is false, strip payload._simulate before calling n8n.
3. Every status change publishes to eventflow:updates.
4. Sweeper: a job scheduler on the maintenance queue, every 30s. It re-adds PENDING events older than 30s under their existing job id. Running two workers must not create two sweepers.
5. Demo cleanup: a daily job scheduler that deletes events older than 24 hours when DEMO_MODE is true.
6. Graceful shutdown: on SIGTERM the worker stops taking jobs, lets active jobs finish, then closes its Redis and Postgres connections. Log each step.
7. Worker metrics on port 9100: eventflow_jobs_total by outcome (succeeded, retried, dead), eventflow_job_duration_seconds histogram, eventflow_queue_depth gauge by state, eventflow_dead_letters_total.

BUILD: API
8. POST /api/events/:id/replay per the spec. The change from DEAD to PENDING is a single conditional update, so two simultaneous calls give one 202 and one 409.
9. Access rule for replay: 10 per minute per IP when DEMO_MODE is true, bearer ADMIN_TOKEN when it is false.

BUILD: N8N AI BRANCH
10. Extend n8n/workflows/eventflow-enrich.json. When LLM_API_KEY is set, call an OpenAI-compatible chat completions endpoint (LLM_BASE_URL, LLM_MODEL) and ask for a JSON object with score, tier and a one-sentence summary. Parse and validate it, and set scoredBy to llm. On any LLM error or invalid output, fall back to the rules branch instead of failing the request. When the key is empty, use rules only.
11. When SLACK_WEBHOOK_URL is set and the tier is hot, post a short message to Slack and set notified to true. A Slack failure must not fail the request.
12. The secret check and the demo-failure check stay ahead of everything else.

TESTS (real Postgres and Redis. Replace n8n with a local stub HTTP server the test controls. Set BACKOFF_BASE_MS to 50.)
- Success: the event ends SUCCEEDED with a result, latency_ms and one SUCCEEDED attempt row.
- Stub returns 500 three times: the event ends DEAD with three FAILED attempt rows, one dead_letters row with reason MAX_ATTEMPTS and a stack trace, and one job in events-dlq.
- Stub returns 500 twice, then 200: the event ends SUCCEEDED with attempt_count 3.
- Stub returns 400: DEAD after one attempt, reason UNRECOVERABLE.
- Stub returns 200 with a body that breaks the contract: DEAD, UNRECOVERABLE.
- Stub hangs past the timeout: treated as retryable.
- Processing an event that is already SUCCEEDED changes nothing and does not call the stub.
- Replay of a DEAD event with the stub now healthy: ends SUCCEEDED, replay_count 1, dead_letters.replayed_at set, events-dlq empty.
- Two replay calls at once: one 202 and one 409. Replay of an event that is not DEAD: 409.
- Sweeper: a PENDING row with no job is processed within one sweep.
- Shutdown: closing the worker during a slow job lets that job finish.

GATE (run all, show output)
1. pnpm -r typecheck && pnpm -r lint, and the api tests all green.
2. docker compose up -d --build. Send a valid webhook with scripts/send-webhook.sh. Within 5 seconds psql shows it SUCCEEDED, with a result holding score, tier, summary and scoredBy.
3. Add a flag to the script that sets payload._simulate to fail_until_replay, and send one. Within about 10 seconds it is DEAD with three attempt rows and a dead_letters row. Show the rows.
4. curl -X POST the replay endpoint for that event: 202, and it ends SUCCEEDED. A second replay call returns 409.
5. Real outage: docker compose stop n8n, send a valid webhook, confirm it ends DEAD. Then docker compose start n8n, replay it, confirm SUCCEEDED.
6. Stop the worker container while a job is running and show the shutdown log lines in order, with the job finishing first.
7. curl -s localhost:9100/metrics | grep eventflow_jobs_total
8. If LLM_API_KEY is set in .env, show one event with scoredBy llm. If it is not, say so and show scoredBy rules.

Update the Progress Log and summarise. Do not commit; I will.
```

## Prompt 4: Dashboard, live stream and simulator

This prompt adds the read endpoints, the server-sent events stream, the simulator and the Next.js dashboard. The stream is checked with `curl -N` before any UI is trusted, which is also the quickest way to see how SSE works on the wire.

```text
You are building session 4 of 5 for EventFlow. Read CLAUDE.md and docs/SPEC.md first, then the Progress Log. Sessions 1 to 3 built everything behind the API: ingestion, the worker, dead letters and replay. This session builds the remaining read endpoints, the live stream, the simulator, and the Next.js dashboard.

The ground rules in CLAUDE.md apply.

BUILD: API
1. GET /api/stats, GET /api/events (cursor pagination; filters for status and source; q matches the event id or idempotency key) and GET /api/events/:id. Response types live in packages/shared. The list returns a payload preview of 200 characters; the detail endpoint returns the full payload.
2. GET /api/config returns {demoMode}. Add this endpoint to docs/SPEC.md.
3. GET /api/stream, a server-sent events endpoint:
   - One dedicated Redis subscriber connection for the whole API process, subscribed to eventflow:updates and fanned out to every connected client. Not one Redis connection per browser.
   - Two message types: event (the changed row, in list shape) and stats (recomputed at most once per second, and only when something changed).
   - A heartbeat comment every 15s, and the header X-Accel-Buffering: no so a reverse proxy does not buffer the stream.
   - Clean up when a client disconnects, with no leaked listeners. Cap concurrent connections at STREAM_MAX_CLIENTS (default 200) and return 503 above it.
   - CORS allows the origin in WEB_ORIGIN.
4. POST /api/simulate:
   - valid: a fake lead payload (name, business email, company, size, budget, message) with a new idempotency key, signed with the demo secret and sent to the real POST /webhooks/demo over HTTP.
   - duplicate: sends the same signed request twice and returns both responses. Expect 202 then 200.
   - downstream_failure: a valid payload plus _simulate set to fail_until_replay.
   - Payloads are generated on the server only. The endpoint accepts no free text from the caller, and the demo secret never reaches the browser.
   - Access: when DEMO_MODE is true, 10 per minute per IP plus a global daily cap of SIMULATE_DAILY_CAP (default 500). When it is false, bearer ADMIN_TOKEN.

BUILD: WEB (apps/web, Next.js App Router, Tailwind, shadcn/ui)
One page. Clean and minimal: an operations tool, not a marketing page. Light and dark mode.
5. Header: project name, a Live or Reconnecting indicator driven by the stream, and a link to the repo from NEXT_PUBLIC_REPO_URL.
6. Four cards: Total events (24h), Success rate, Queue depth (waiting + active + delayed), Dead letters.
7. Simulate bar with three buttons: Valid, Duplicate, Downstream failure. Show the API response in a toast. For Duplicate, show both status codes.
8. Event log table: time, source, type, status badge, attempts, latency, actions. Filters for status and source, a search box, and Load more. A Replay button on DEAD rows only.
9. Detail drawer on row click: the full payload and result as formatted JSON, the attempt timeline with each error message and an expandable stack trace, the dead-letter reason, and a Replay button.
10. Live updates: a useEventStream hook built on the browser EventSource, connecting straight to the API at NEXT_PUBLIC_API_URL and not through a Next.js route. Event messages insert or update rows in place. Stats messages update the cards. On reconnect, refetch the first page and the stats, because messages sent while disconnected are lost.
11. A row that arrives while a filter is active appears only if it matches the filter.
12. Empty, loading and error states for the table and the cards. A 429 shows a plain message about the rate limit.
13. When demoMode is false, hide Simulate and Replay and show a short read-only note. The web app never holds the admin token.

TESTS
- API: stats maths (success rate is succeeded / (succeeded + dead), and zero events gives null, not NaN). List filters and cursor. Simulate returns 202 for valid, and 202 then 200 for duplicate. The simulate rate limit returns 429. The stream emits an event message after a webhook is ingested and another when it succeeds. The stream cleans up on disconnect.
- Web: component tests for the status badge, for the row logic in the stream hook (insert, update in place, ignore a filter mismatch), and for the simulate bar.

GATE (run all, show output)
1. pnpm -r typecheck && pnpm -r lint && pnpm -r test, and the web production build succeeds.
2. docker compose up -d --build
3. In one terminal run curl -N localhost:3001/api/stream. In another, POST {"scenario":"valid"} to localhost:3001/api/simulate. Show the stream output: event messages for PENDING, PROCESSING and SUCCEEDED, a stats message, and a heartbeat within 15 seconds.
4. Simulate duplicate: the response shows 202 and 200.
5. Simulate downstream_failure: the stream shows RETRYING and then DEAD within about 10 seconds. Replay it and the stream shows it reach SUCCEEDED.
6. Send 11 simulate calls inside a minute. The 11th returns 429.
7. curl -s localhost:3001/api/stats agrees with counts from psql. Show both.
8. Load localhost:3000 in a headless browser (Playwright is fine). Click Downstream failure, wait for DEAD, click Replay, wait for SUCCEEDED. Save a screenshot at each state into docs/screenshots and report any console errors.

Then list three things I should click to check it by eye. Update the Progress Log and summarise. Do not commit; I will.
```

## Prompt 5: End-to-end tests and case-study README

This prompt adds no features. It proves the whole stack from a clean start, adds CI, and writes the README and Loom script, with a rule that every number in the README comes from something actually run in the repo.

```text
You are building session 5 of 5 for EventFlow. Read CLAUDE.md, docs/SPEC.md and the whole Progress Log. The system is feature-complete. This session adds end-to-end tests, CI, and a README written as an engineering case study. Do not add features. If you find a bug, fix it and note it in the Progress Log.

The ground rules in CLAUDE.md apply.

PART A: END-TO-END TESTS (Jest and Supertest against the full Docker stack, including the real n8n)
Add a test:e2e script that expects docker compose to be up. Cover:
1. Happy path: a signed webhook returns 202 and reaches SUCCEEDED with a valid result within 10 seconds.
2. Duplicate: the same request twice returns 202 then 200, with one row.
3. Concurrency: 50 identical requests at once produce one row and one processed job.
4. Failure and recovery: downstream_failure through /api/simulate reaches DEAD with three attempts and a stored stack trace. Replay takes it to SUCCEEDED.
5. Stream: a client on /api/stream sees a new event go from PENDING to SUCCEEDED, in order.
6. Security: bad signature, stale timestamp, unknown source, oversized body.
7. Crash recovery: insert a PENDING row directly with no job. The sweeper processes it within 60 seconds.
Tests clean up their own rows. Poll with a timeout instead of sleeping.

PART B: CI
A GitHub Actions workflow: install, typecheck, lint, unit and integration tests with Postgres and Redis service containers, and a build of both apps. Run the e2e suite with docker compose in a separate job.

PART C: README.md AS AN ENGINEERING CASE STUDY
Audience: a hiring manager or prospective client who gives it two minutes, then an engineer who reads the rest. Write in the first person, plain and specific, the way an engineer writes up their own work. No emoji, no wall of badges, no hype words, and no feature bullets that restate the folder structure. Every number must come from something you ran in this repo. If you did not measure it, do not state it.
Sections, in this order:
1. Summary: one paragraph on what it is and the three failures it handles (duplicate deliveries, a failing downstream, a crash mid-flight).
2. Try it in 30 seconds: the one command, the URL, and three clicks (Valid, Downstream failure, Replay). Leave clearly marked placeholder lines for the live demo URL and the Loom link.
3. Architecture: a Mermaid flowchart of the services, and a Mermaid sequence diagram of one webhook from receipt to SUCCEEDED that includes the retry and dead-letter path.
4. Design decisions and trade-offs. For each: the decision, the alternative, why, and what it costs. Cover at least:
   - Postgres plus Redis for idempotency, instead of Redis alone
   - a sweeper, instead of a transactional outbox
   - building dead letters on top of BullMQ
   - at-least-once delivery and the risk of a double notification
   - writing DEAD inside the processor, instead of in a listener
   - server-sent events, instead of polling or WebSockets
   - one image with two entrypoints for the API and the worker
   - n8n for the AI step, instead of application code
5. Failure modes: a table of what breaks, what the system does, and the test that proves it, linked to the test file.
6. Measured results: rerun scripts/load-test now and report p50, p95, p99 and requests per second, with the machine and settings used. Add the time from webhook received to SUCCEEDED, taken from the events table.
7. Observability: the metrics exposed, one sample structured log line, and what Grafana would add.
8. Running it: prerequisites, a table of environment variables, and the commands for dev, tests and e2e.
9. What I would do next: an outbox, per-tenant secrets in the database, Grafana dashboards, deduplication inside the n8n workflow.
Use the screenshots in docs/screenshots.

PART D: docs/loom-script.md
A two-minute demo script with timestamps from 0:00 to 2:00. For each segment give what is on screen and what I say. Order: the problem in one sentence, Simulate valid, Simulate duplicate, Simulate downstream failure with the retries visible live, the stack trace on the dead letter, Replay, then docker compose stop n8n and the recovery, ending on the architecture diagram. About 280 spoken words.

GATE (run all, show output)
1. pnpm -r typecheck && pnpm -r lint && pnpm -r test
2. docker compose down -v && docker compose up -d --build, then the e2e suite, all green from a clean start.
3. Run the e2e suite three times in a row. Report any flaky test and fix the cause, not the timeout.
4. Every Mermaid block in the README parses. Render them with the Mermaid CLI, or validate another way and say how.
5. Every relative link and test-file link in the README points at a path that exists. Show the check.
6. List every number in the README and where it came from.
7. git status shows no .env or secrets. Boot the stack from a fresh copy of .env.example to prove it is complete.

Write the final Progress Log entry: what is done, known limits, and anything in the spec that changed along the way. Do not commit; I will.
```

## After the build

The five prompts end with a stack that runs locally in demo mode. Two pieces sit outside them on purpose.

### Live demo

Deployment is a sixth session, written once Prompt 5’s gate is green, because the choice of host decides its commands. It has to do five things:

- Put HTTPS in front of the web app and the API with a reverse proxy, with buffering off for `/api/stream`.
- Expose only the web app and the API. n8n, Postgres, Redis and the worker’s metrics port stay private.
- Set `DEMO_MODE=true`, fresh secrets, `WEB_ORIGIN` and `NEXT_PUBLIC_API_URL`.
- Set a spend limit at the LLM provider, since the simulator is public.
- Record the Loom from the script, then fill the two placeholders in the README.

### Grafana

Add Prometheus and Grafana to Compose under an optional profile, scraping `/metrics` on the API and the worker. The first dashboard shows ingest rate, ingest p95, queue depth and dead letters.
