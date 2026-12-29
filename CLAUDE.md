# EventFlow

Fault-tolerant webhook ingestion and AI automation engine. It is a portfolio project, so reviewers read the code.

**Spec:** [docs/SPEC.md](docs/SPEC.md) is the source of truth for all five build sessions. Read it before changing anything, then read the Progress Log below for anything that differs from it.

## Ground rules

- Install the current stable release of every dependency and pin exact versions. Before using an API from NestJS, BullMQ, Prisma, n8n or Next.js, read the docs for the version you installed. Do not work from memory: all of these changed a lot in the last year.
- Do not weaken the spec to make a check pass. If something cannot work as specified, stop and tell me what you found.
- No secrets in git. Every setting goes through .env, with a complete .env.example.
- Finish by running every command in the GATE section and showing me the real output.

## Toolchain

- Node 24 (`.nvmrc`). The machine's default shell Node may be older. Each shell must switch first:
  `source ~/.nvm/nvm.sh && nvm use 24.24.0 >/dev/null && <command>`
- pnpm comes from corepack and is pinned by `packageManager` in the root `package.json` (`pnpm@12.31.0`). Run `corepack enable pnpm` once under Node 24.
- pnpm only runs dependency install scripts listed under `allowBuilds` in `pnpm-workspace.yaml`.
- Dependencies are pinned to exact versions (no `^` or `~`). TypeScript is pinned to 6.0.x because typescript-eslint and the Nest CLI do not support TypeScript 7 yet.

## Layout

- `apps/api`: NestJS 12, CommonJS, Jest. Two entrypoints: `src/main.ts` (HTTP, port 3001) and `src/worker.ts` (no HTTP). Prisma schema and migrations in `prisma/`, config in `prisma.config.ts`. The Prisma client is generated into `src/generated/prisma` (gitignored) by `pnpm install` (postinstall) or `pnpm --filter @eventflow/api prisma:generate`.
  - `src/config`: Zod env schema, validated by `@nestjs/config` at boot. Inject `AppConfig` (typed getters), not `ConfigService` or `process.env`.
  - `src/common`: `PrismaService`, the shared ioredis client (`REDIS` token), `EventUpdatesPublisher` (pub/sub), `LoggingModule.forRoot(service)` (nestjs-pino).
  - `src/app.setup.ts`: `configureApp(app)`, the HTTP pipeline shared by `main.ts` and the tests (pino logger, webhook metrics, raw body parser on `/webhooks`, JSON parser elsewhere, both 256 KB). Create the app with `{ bodyParser: false, bufferLogs: true }`.
  - `src/webhooks`: signature guard, `IngestionService` (the spec's flow and four failure rules), `EventStore` (raw `INSERT ... ON CONFLICT DO NOTHING`).
  - `src/queue`: BullMQ via `@nestjs/bullmq`, queue names, job id helper and scheduler constants in `queue.constants.ts`, `EventsQueueProducer` (`QueueModule`: events and events-dlq). Worker side (`WorkerQueueModule`, imported only by `worker.module.ts`): `EventProcessor` (one attempt of one job), `MaintenanceService` (sweeper and demo cleanup schedulers on the maintenance queue), `WorkerRunner` (creates the BullMQ `Worker`s in `start()`, closes them in `stop()`).
  - `src/n8n`: `N8nClient` (POST to the enrich webhook, one `N8N_TIMEOUT_MS` deadline, contract validation) and `N8nCallError` (retryable or not, HTTP status).
  - `src/events`: `EventsRepository` (every status transition, transactions, conditional replay update), `ReplayService`, `EventsController` (`POST /api/events/:id/replay`).
  - `src/common/action-access.guard.ts`: `@ProtectedRoute(action)` + `ActionAccessGuard` (rate limit `rl:{action}:{ip}` in demo mode, bearer `ADMIN_TOKEN` otherwise). Replay and simulate use it.
  - `src/events/events-query.service.ts`: `GET /api/events` (keyset cursor over `(received_at, id)` with microseconds) and `GET /api/events/:id`. `src/stats`: `StatsService` (one SQL statement plus BullMQ job counts), `GET /api/stats`. `src/config/public-config.controller.ts`: `GET /api/config`.
  - `src/stream`: `StreamHub` (one dedicated ioredis subscriber per API process, fan-out to SSE clients, stats throttle, `STREAM_MAX_CLIENTS` slots tied to Nest's `@SseSignal()`), `StreamController` (`@Sse('stream')`).
  - `src/simulate`: `fakeLead()`, `SimulateService` (signs with the demo secret, POSTs to its own `/webhooks/demo` on the port it listens on, global daily cap `rl:simulate-daily:{YYYY-MM-DD}`), `SimulateController`.
  - Every status change is published in list shape (`EventSnapshot` = `EventListItem` fields, built by `SNAPSHOT_RETURNING` in `events.repository.ts`), so the stream forwards messages without a database read.
  - `src/metrics`: per-app prom-client registry, `GET /metrics`. Worker: `WorkerMetricsService` (own registry) and `WorkerMetricsServer` (plain `node:http` on `WORKER_METRICS_PORT`: `GET /metrics`, `GET /health`). `src/health`: `GET /health`, `GET /health/ready`.
  - `test/`: integration tests against the compose Postgres and Redis (`*.spec.ts`, run by `pnpm test`), and the e2e suite (`*.e2e-spec.ts`, run by `test:e2e`) against the running Docker stack: `e2e-env.ts` (root `.env`, API on `127.0.0.1:3001`, worker on `127.0.0.1:9100`, the stack's own Postgres and Redis), `e2e-global-setup.ts` (fails fast if the stack is not up), `e2e-helpers.ts` (`E2eContext`: supertest, pg, ioredis, BullMQ queues, and `cleanup()` that deletes every tracked event, its idempotency key and its jobs). `wait.ts` (`waitFor`, `sleep`) and `signing.ts` (`signedHeaders`) have no Nest imports so both suites can use them. `worker.spec.ts` boots the API and the WorkerModule and replaces n8n with `n8n-stub.ts` (fixed port `TEST_N8N_STUB_PORT`, default 5699); `test-env.ts` sets `BACKOFF_BASE_MS=50`, `N8N_TIMEOUT_MS=1500` and a test `N8N_SHARED_SECRET` for every test file. `bullmq-semantics.spec.ts` pins down how BullMQ counts attempts.
- `apps/web`: Next.js 16 App Router, Tailwind CSS 4, shadcn/ui (`components.json`, components in `src/components/ui`). Built as `output: "standalone"`. One client-rendered page (`src/components/dashboard/dashboard.tsx`) that talks to the API directly at `NEXT_PUBLIC_API_URL`: `src/lib/api.ts` (fetch helpers, `ApiError`), `src/lib/event-rows.ts` (how a stream message changes the loaded rows), `src/hooks/use-event-stream.ts` (EventSource, Live/Reconnecting, refetch on reconnect). Light and dark mode through next-themes. Component tests with Vitest + React Testing Library + jsdom (`vitest.config.mts`, `src/**/*.test.tsx`).
- `packages/shared`: types and schemas used by both apps. ESM, compiled to `dist/` by its `prepare` script during `pnpm install`. Rebuild with `pnpm --filter @eventflow/shared build` after changing it.
- `n8n/workflows/eventflow-enrich.json`: the n8n workflow, fixed id `EvFlwEnrich00001`.
- `docker/`: Dockerfiles and the n8n-init script. `scripts/`, `docs/`.

## Commands

Workspace (from the repo root, under Node 24):

| Command | What it does |
| --- | --- |
| `pnpm install` | Install, build `packages/shared`, generate the Prisma client |
| `pnpm dev` | Build shared, then run api, web and the shared watcher in parallel (needs Postgres and Redis from compose) |
| `pnpm build` | Build every package |
| `pnpm lint` / `pnpm -r lint` | oxlint (api, shared) and ESLint (web), warnings fail |
| `pnpm typecheck` / `pnpm -r typecheck` | `tsc --noEmit` everywhere (`next typegen` first for web) |
| `pnpm test` / `pnpm -r test` | Unit and integration tests (Jest in api, Vitest in web) |
| `pnpm --filter @eventflow/web test --reporter=verbose` | Web component tests, listing every test name |
| `node scripts/dashboard-check.mjs [--url http://localhost:3000]` | Headless Chromium against the running stack: Downstream failure -> DEAD -> Replay -> SUCCEEDED, screenshots into `docs/screenshots`, reports console errors (exit 1 if any). Needs `pnpm exec playwright install chromium` once |
| `pnpm --filter @eventflow/api dev:worker` | Run the worker locally in watch mode |
| `pnpm --filter @eventflow/api prisma:migrate:dev --name <name>` | Create and apply a migration against the compose Postgres (uses `DATABASE_URL` from the root `.env`) |
| `pnpm --filter @eventflow/api test` | Unit and integration tests. Needs Postgres and Redis from compose; uses `TEST_DATABASE_URL` (created and migrated automatically) and `TEST_REDIS_URL` (db index 1, flushed per test) |
| `pnpm --filter @eventflow/api test --reporters=default --verbose` | Same, listing every test name. Jest 30 switches to a terse "agent" reporter when it detects an AI agent's env vars (`CLAUDECODE`, `AI_AGENT`, ...) |
| `pnpm --filter @eventflow/api test:e2e` | e2e suite (`test/*.e2e-spec.ts`) against the running stack (`docker compose up -d --build` first; it needs `DEMO_MODE=true`). About 35 s, most of it the sweeper test. Deletes its own rows, keys and jobs |
| `node scripts/measure-latency.mjs [--count 200] [--rate 20] [--keep]` | Sends signed webhooks at a steady rate through the stack, waits for them, prints received -> SUCCEEDED percentiles from `events.latency_ms` for exactly those events, then deletes them |
| `node scripts/check-mermaid.mjs [--file README.md] [--out DIR]` | Parses and renders every Mermaid block with the pinned `mermaid` package in headless Chromium (Playwright); exit 1 on any failure |
| `node scripts/check-links.mjs README.md docs/loom-script.md` | Every relative link and image must exist, and `#fragments` must match a heading; exit 1 otherwise |
| `scripts/send-webhook.sh [--source demo\|crm] [--key KEY] [--bad-signature] [--simulate-fail] [--url URL]` | Sign a sample lead with openssl and POST it with curl; prints body and status. `--simulate-fail` adds `payload._simulate: "fail_until_replay"` (n8n answers 500 until the event is replayed) |
| `curl -X POST localhost:3001/api/events/<id>/replay` | Replay a DEAD event (202, 409 if not DEAD, 404 if unknown). Add `-H "Authorization: Bearer $ADMIN_TOKEN"` when `DEMO_MODE=false` |
| `curl -N localhost:3001/api/stream` | Watch the live stream (`event` and `stats` messages, `: heartbeat` every 15 s) |
| `curl -s -X POST localhost:3001/api/simulate -H 'Content-Type: application/json' -d '{"scenario":"valid"}'` | Simulate a webhook (`valid`, `duplicate`, `downstream_failure`). 10 per minute per IP and `SIMULATE_DAILY_CAP` per day in demo mode; clear the per-IP windows with `docker compose exec redis redis-cli --scan --pattern 'rl:simulate:*'` piped to `xargs redis-cli del` |
| `curl -s 'localhost:3001/api/events?status=DEAD&limit=10'` / `curl -s localhost:3001/api/stats` | Read endpoints |
| `curl -s localhost:9100/metrics` | Worker metrics (`eventflow_jobs_total`, `eventflow_job_duration_seconds`, `eventflow_queue_depth`, `eventflow_dead_letters_total`) |
| `scripts/n8n-smoke.sh [--wrong-secret] [--simulate-fail] [--replay-count N]` | Call the n8n workflow directly |
| `pnpm load-test [--duration 20] [--connections 50] [--keep]` | `scripts/load-test.mjs`: autocannon, unique signed bodies, prints p50/p90/p95/p99. Pauses the events queue during the run, then deletes the run's events, jobs and idempotency keys and resumes the queue. `--keep` skips both |

Docker (compose project name `eventflow`):

| Command | What it does |
| --- | --- |
| `cp .env.example .env` | First run only. Replace the `change-me` values. |
| `docker compose up --build` | Build and start the whole stack |
| `docker compose up -d --build` | Same, detached |
| `docker compose ps` | Status and health |
| `docker compose logs -f <service>` | Follow logs |
| `docker compose down` | Stop, keep volumes |
| `docker compose down -v` | Stop and delete all data (Postgres, Redis, n8n) |
| `docker compose exec postgres psql -U eventflow -d eventflow` | psql shell |
| `docker compose exec redis redis-cli` | Redis shell |

Ports: web 3000, api 3001, Postgres 5432, n8n 5678, Redis 6379, worker metrics 9100.

API endpoints: `POST /webhooks/:source`, `GET /api/stats?window=24h`, `GET /api/events`, `GET /api/events/:id`, `POST /api/events/:id/replay`, `POST /api/simulate`, `GET /api/config`, `GET /api/stream`, `GET /health`, `GET /health/ready`, `GET /metrics`. Worker (port 9100): `GET /metrics`, `GET /health`.

## Docker notes

- Start order: postgres and redis (healthchecks) -> migrate (one-shot `prisma migrate deploy`) -> api (healthcheck on `/health`) and worker -> web. n8n-init (one-shot) -> n8n (healthcheck on `/healthz/readiness`) -> worker.
- api and worker share the image `eventflow-api:local` (`docker/api.Dockerfile`, target `runtime`); only the command differs. migrate uses the `migrate` target, which still has the Prisma CLI.
- Every Node container runs `node` directly as PID 1's command (no pnpm or npm wrapper), so SIGTERM reaches the app. `stop_grace_period` is 30s.
- The worker has a healthcheck on `http://127.0.0.1:9100/health`. On SIGTERM it logs, in order: `SIGTERM received`, `stopped taking new jobs, waiting for active jobs to finish` (with the active count), the active jobs' own lines, `active jobs finished, BullMQ workers closed`, `metrics server closed`, `Postgres connection closed`, `Redis connection closed`, `Shutdown complete`.
- `docker compose up` or `docker compose start <service>` also re-runs exited one-shot dependencies (`migrate`, `n8n-init`), even while n8n is running. `migrate` is idempotent. n8n-init takes an exclusive `flock` on `/home/node/.n8n/eventflow-n8n.lock` (n8n data volume) before writing anything; the n8n server holds that lock for its whole life (`docker/n8n-server.sh`, the n8n container's entrypoint wrapper), so a re-run next to a live n8n logs `the n8n server is running, skipping the import (nothing written)` and exits 0. `docker compose restart n8n` does not run n8n-init; the workflow stays published in SQLite. Use `docker compose up -d --force-recreate n8n-init n8n` when the workflow or the credential changes: compose stops the old n8n while recreating, before n8n-init starts, so the import runs.
- Inside compose, services reach each other by service name (`postgres`, `redis`, `n8n`). The host-side URLs in `.env` (`DATABASE_URL`, `REDIS_URL`, `N8N_URL`) are for tools run on the host.
- `NEXT_PUBLIC_*` variables are baked into the web image at build time. Rebuild web after changing them.

## n8n

- Image `n8nio/n8n:3.7.6`, data in SQLite on the `n8n_data` volume.
- `docker/n8n-init.sh` runs on every boot: lock check (above), `n8n import:credentials` (the LLM key credential), `n8n import:workflow`, then `n8n publish:workflow --id=EvFlwEnrich00001`. Import overwrites the stored copy and leaves it unpublished; publish makes it live. The n8n server waits for the lock, so the CLI and the server never write to SQLite at once.
- n8n 3.x seeds its data encryption key only in the server commands (`n8n start`, webhook, worker), not in the CLI import commands (`dist/commands/base-command.js`, `seedsInstanceIdentity`). On a new database `import:credentials` fails with `No active encryption key found`; n8n-init then starts `n8n start` once inside its own container (5678 not published), waits for `/healthz/readiness`, stops it, and imports again (about 15 s extra on the first boot only).
- LLM API key: an n8n **Header Auth** credential, id `EvFlwLlmKey00001`, name `EventFlow LLM API key`, header `Authorization: Bearer <LLM_API_KEY>`, used by the workflow's `Ask LLM` HTTP Request node. n8n-init builds the credential JSON from its environment with `node` into a `umask 077` temp file in the n8n-init container, imports it (n8n encrypts the plain `data` with `N8N_ENCRYPTION_KEY`, and overwrites the same id every boot, so changing or clearing the key in `.env` takes effect on the next boot) and deletes the file. The key is never in a tracked file and is not passed to the n8n server container. An empty key still imports the credential with an empty value; the n8n container gets `LLM_ENABLED: ${LLM_API_KEY:+true}` (compose interpolation: `true` when the key is set, empty otherwise), and the workflow only calls the LLM when `$env.LLM_ENABLED === 'true'`. n8n-init checks the import output for `Successfully imported 1 credential` because n8n's import commands log errors without a non-zero exit.
- The workflow reads `$env.N8N_SHARED_SECRET`, `$env.LLM_ENABLED`, `$env.LLM_BASE_URL`, `$env.LLM_MODEL` and `$env.SLACK_WEBHOOK_URL`. n8n blocks `$env` by default, so the n8n container sets `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` and receives only those variables. Trade-off: anyone who can edit workflows in this n8n instance can read them. n8n is not exposed publicly.
- Workflow order: Webhook -> secret check (401) -> demo-failure check (500) -> rules score -> `LLM configured?` -> `Ask LLM` (POST `{LLM_BASE_URL}/chat/completions`, `response_format: json_object`, 5 s timeout, never errors) -> `Use LLM score` (validates score 0-100, tier, one summary; anything else keeps the rules result) -> `Hot lead and Slack set?` -> `Post to Slack` (3 s timeout, never errors) -> `Mark notified` (true only on a 2xx) -> 200. The LLM and Slack timeouts add up to 8 s, under the worker's 10 s `N8N_TIMEOUT_MS`.
- To change the workflow: edit the JSON (or edit in the UI and export it over the file, keeping the id), then `docker compose up -d --force-recreate n8n-init n8n`.
- Task runners run in internal mode (n8n logs a deprecation warning). External mode needs an extra `n8nio/runners` container, which is not in the spec's service list.

## Progress Log

### Session 1: infrastructure, database and n8n (29 Dec 2026)

**Built**

- pnpm workspace: `apps/api`, `apps/web`, `packages/shared`. Strict TypeScript everywhere. Root scripts `dev`, `build`, `lint`, `typecheck`, `test`.
- `apps/api`: NestJS scaffold (`nest new --type cjs`, which sets up Jest). `src/main.ts` serves `GET /health` -> `{"status":"ok"}` on 3001. `src/worker.ts` starts a Nest application context with no HTTP and handles SIGTERM. `PrismaModule` and `PrismaService` (driver adapter `@prisma/adapter-pg`) in `src/common`. One unit test and one e2e test for `/health`.
- Prisma: schema with `events`, `event_attempts`, `dead_letters` and enum `event_status`, snake_case in Postgres and mapped to camelCase. First migration `20261229103852_init`, hand-edited to add the two check constraints and to declare both uniques as table constraints (`ALTER TABLE ... ADD CONSTRAINT ... UNIQUE`) instead of Prisma's default unique indexes. `prisma migrate diff` against the schema reports no drift.
- `apps/web`: Next.js App Router, Tailwind CSS 4, shadcn/ui (`base-nova` style, Base UI primitives), placeholder page using the shadcn Button. Standalone output for Docker.
- `packages/shared`: `EVENT_STATUSES`, `EventStatus`, `HealthResponse` (used by the API health controller).
- Docker Compose (`name: eventflow`): postgres, redis (AOF on, `noeviction`), n8n-init, n8n, migrate, api, worker, web. Healthchecks on postgres, redis, n8n, api and web. api and worker share one image with different commands. Every Node container runs `node` directly.
- n8n workflow `n8n/workflows/eventflow-enrich.json` (id `EvFlwEnrich00001`): Webhook (POST `eventflow-enrich`, responds through Respond to Webhook nodes) -> secret check (401) -> demo-failure check (500) -> rules scoring in a Code node -> 200 with `{score, tier, summary, scoredBy: "rules", notified: false}`. Imported and published by `docker/n8n-init.sh` on every boot.
- `scripts/n8n-smoke.sh`: sends a sample lead to the workflow (`--wrong-secret`, `--simulate-fail`, `--replay-count N`).

**Versions installed (exact)**

- Runtime and tools: Node 24.24.0 (images `node:24.24.0-alpine`), pnpm 12.31.0 (corepack), TypeScript 6.0.3, Docker images `postgres:19.0-alpine`, `redis:8.12.2-alpine`, `n8nio/n8n:3.7.6` (the `stable` tag on 29 Dec 2026).
- api: @nestjs/common, core, platform-express and testing 12.7.6, @nestjs/cli 12.1.0, @nestjs/schematics 12.1.0, prisma 7.10.1, @prisma/client 7.10.1, @prisma/adapter-pg 7.10.1, pg 8.23.1, dotenv 18.0.10, reflect-metadata 0.2.2, rxjs 7.8.2, jest 30.5.2, ts-jest 29.4.16, supertest 7.3.2, oxlint 1.100.0, oxlint-tsgolint 7.1.2000, prettier 3.10.3, @types/node 24.19.5.
- web: next 16.5.3, react and react-dom 19.3.1, tailwindcss and @tailwindcss/turbopack 4.3.5, shadcn 4.24.1, @base-ui/react 1.10.0, class-variance-authority 0.7.1, cn 0.5.2, lucide-react 1.96.0, tw-animate-css 1.5.0, eslint 10.17.0, eslint-config-next 16.5.3.

**Differences from the spec and the build prompt, and why**

- Prisma 8.0.1 is now npm `latest`. The locked decision is Prisma 7, so Prisma is pinned to 7.10.1 (npm tag `prev`, the version the Prisma 7 NestJS guide installs).
- TypeScript 7.1.2 is npm `latest`, but typescript-eslint (peer `<6.1.0`) and @nestjs/cli (`~6.0.2`) do not support it. Pinned to 6.0.3.
- The API is CommonJS, not ESM as in the Prisma guide. Later sessions require Jest, and `nest new` only pairs Jest with `--type cjs` (ESM projects get Vitest). The Prisma generator sets `moduleFormat = "cjs"` and `importFileExtension = ""`; without the second, the Docker build generated `.ts` import paths that failed at runtime. Nest 12 packages are ESM-only and load through Node's `require(esm)`.
- Lint in api and shared is oxlint (what `nest new` 12 generates), not ESLint. Web uses ESLint from create-next-app.
- Foreign keys carry Prisma's default `ON UPDATE CASCADE` in addition to the spec's `ON DELETE CASCADE`. Ids never change, so it has no effect.
- `received_at` and `failed_at` default to `CURRENT_TIMESTAMP`, which is Postgres's spelling of `now()`.
- n8n-init runs before n8n (n8n waits for it to exit 0) rather than alongside it, so the CLI and the server never share the SQLite file at the same time.
- n8n's JS task runner runs in internal mode, which n8n 3.x logs as deprecated. External mode needs an `n8nio/runners` container that is not in the spec's service list. n8n also logs that the Python runner is unavailable; the workflow does not use Python.
- The worker has no healthcheck yet (it has no HTTP server until the metrics endpoint in session 3) and holds its event loop open with a timer until SIGTERM. Port 9100 is mapped but nothing listens on it yet.
- pnpm peer warnings, both from upstream scaffolds: eslint-config-next 16.5.3 pulls plugins that declare `eslint <=9` while create-next-app installs ESLint 10; @angular-devkit/core inside @nestjs/cli wants chokidar 6 and gets 5. Lint and build pass.

### Session 2: ingestion and idempotency (29 Dec 2026)

**Built**

- Config (`src/config`): Zod schema for every variable the API and worker read, validated by `@nestjs/config` (`validationSchema`, Standard Schema). A missing or invalid value stops boot with `Config validation error: ...`. Secrets (`WEBHOOK_SECRET_*`, `ADMIN_TOKEN`) must be at least 16 characters, `DEMO_MODE` must be `true` or `false`. The worker validates the same schema.
- Logging: nestjs-pino, one JSON line per log call, `service` field (`eventflow-api` / `eventflow-worker`), request id (`X-Request-Id` in and out). The webhook controller calls `PinoLogger.assign({ eventId })` as soon as the id exists (new or stored), and `assignResponse: true` puts it on pino-http's `request completed` line too. Headers are not logged. `/health*` and `/metrics` are not access-logged.
- Raw body: `express.raw` mounted on `/webhooks` keeps the request body as a Buffer (any content type, limit 256 KB, `inflate: false` so a compressed body is refused with 415 instead of being verified after decompression). Parser errors are answered as JSON (`{"statusCode":413,"message":"Payload Too Large"}`). Other routes get `useBodyParser('json', { limit: '256kb' })`.
- `WebhookSignatureGuard`: unknown source 404; then HMAC-SHA256 of `{timestamp}.{rawBody}` compared with `timingSafeEqual`, timestamp within 300 s. Every failure (missing, malformed, stale, wrong) returns the same 401 body `{"message":"Invalid signature","error":"Unauthorized","statusCode":401}`, and the digest comparison runs even when the format check fails.
- `IngestionService`: event id `randomUUID()`, `SET idem:{source}:{key} <id> EX 86400 NX GET`, then `INSERT ... ON CONFLICT (source, idempotency_key) DO NOTHING RETURNING ...`, enqueue, publish, respond. The four failure rules are implemented and each has a test.
- Queue: `@nestjs/bullmq` registers `events`; jobs `process-event`, id `{eventId}_{replayCount}`, 3 attempts, exponential backoff from `BACKOFF_BASE_MS`, data `{eventId, replayCount}`. No processor, so jobs sit in `wait`.
- Publisher: `EventUpdatesPublisher` publishes `EventUpdateMessage` (type, Zod schema and `EVENT_UPDATES_CHANNEL` in `packages/shared`) on every new event.
- Health: `GET /health` (liveness, no dependencies) and `GET /health/ready` (Postgres `SELECT 1` and Redis `PING`, 2 s timeout each, 503 with per-check status when one is down).
- Metrics: `GET /metrics` with default process metrics, `eventflow_webhooks_received_total{source,outcome}` and `eventflow_ingest_duration_seconds{source,outcome}`, both recorded by an Express middleware mounted ahead of the body parser so 413s are counted too.
- `scripts/send-webhook.sh` and `scripts/load-test.mjs` (`pnpm load-test`).
- Tests: 14 integration tests (`test/webhooks.spec.ts`, every case in the prompt plus 413 and `/metrics`), unit tests for the signature check, the env schema and the health controller, and the e2e health test (now booting the full AppModule). They run against `eventflow_test` and Redis db 1; Jest's global setup creates the database and runs `prisma migrate deploy`, and refuses a database not ending in `_test` or Redis db 0.

**New dependencies (exact)**

- api: @nestjs/bullmq 12.1.0, bullmq 6.9.3, ioredis 6.2.0, @nestjs/config 12.1.2, zod 4.6.7, nestjs-pino 5.3.2, pino 10.4.0, pino-http 11.0.0, prom-client 15.1.3, express 5.3.0 (same version @nestjs/platform-express ships; imported for `express.raw`).
- shared: zod 4.6.7. Root (dev): autocannon 9.0.0.
- `pnpm-workspace.yaml`: `msgpackr-extract: false` under `allowBuilds` (optional native speedup of msgpackr, a bullmq dependency; prebuilt binaries are used when present, the JS fallback otherwise).

**New environment variables** (in `.env.example`): `LOG_LEVEL` (also passed to api and worker in compose), `TEST_DATABASE_URL`, `TEST_REDIS_URL`.

**Differences from the spec and the build prompt, and why**

- bullmq is 6.9.3, not npm `latest` 6.9.6. 6.9.4 to 6.9.6 were published on 29 Dec 2026, inside pnpm 12's default `minimumReleaseAge` window, and pnpm refused them (it offered to add a `minimumReleaseAgeExclude` entry). The supply-chain guard was kept and the newest release outside the window was pinned. Bump once 6.9.6 is a day old if wanted.
- The Redis write is `SET key id EX 86400 NX GET` rather than `SET NX` followed by `GET`: the same NX/EX semantics, but an existing key returns its event id in the same atomic round trip (Redis >= 7), so there is no window where the key vanishes between the two calls.
- Rule 2 (unique conflict after a lost Redis key) also writes the stored event id back to the Redis key, overwriting the id this request had just set, so the next duplicate takes the fast path.
- The signature is checked before the body is parsed as JSON. An unsigned or wrongly signed malformed body gets 401, a correctly signed one gets 400.
- `eventflow_webhooks_received_total` has a fourth outcome, `error` (5xx), next to the spec's accepted, duplicate and rejected, so failed ingests are visible. `rejected` covers 400, 401, 413 and 415. Unknown sources (404) are not counted, because the label would come from the URL and could grow without bound. Every series for both sources is exported from 0 at boot.
- The spec does not say where `event_type` comes from. It is `payload.type`, else `payload.eventType`, when that is a non-empty string, else null.
- pino-http runs as Nest middleware, after the raw body parser, so a 413 from the parser has no access-log line (it is still in the metrics).
- Redis pub/sub ignores the db index, so the test suite's `eventflow:updates` messages reach any subscriber on the compose Redis. Nothing subscribes yet; session 4's SSE stream will see test traffic if tests run while the dashboard is open.
- A payload containing the JSON escape `\u0000` is valid JSON but Postgres jsonb rejects it, so it falls under rule 3 (500, key released) and the sender will keep retrying. Not handled further.
- Jest 30 picks a terse "agent" reporter when it detects an AI agent's environment, which hides test names. Pass `--reporters=default --verbose` to see them (Commands table).

**Load test (gate step 8)**

`node scripts/load-test.mjs --duration 20 --connections 50` against the Docker stack (`docker compose up -d --build`, api container, `LOG_LEVEL=info` so every request writes two JSON log lines, no worker processing). Machine: Apple M1 Pro, 8 cores, 16 GB, macOS 26.5.2, Docker Desktop VM with 8 CPUs and 7.75 GB. Client: autocannon 9.0.0 on the host under Node 24.24.0, pipelining 1. Every request was a new event (unique `payload.id`) through the full path.

| metric | gate run (recorded) | earlier run, same settings |
| --- | --- | --- |
| requests | 47,242 (all 202, 0 errors, 0 timeouts) | 49,782 (all 202, 0 errors, 0 timeouts) |
| throughput | 2,355.0 req/s | 2,484.1 req/s |
| p50 | 18.31 ms | 17.10 ms |
| p90 | 29.51 ms | 28.61 ms |
| p95 | **37.50 ms** | 35.73 ms |
| p99 | 69.80 ms | 71.34 ms |
| max | 267.96 ms | 173.20 ms |

The recorded p95 is **37.50 ms**, from the final gate run. The earlier run is the first gate pass, before the code was reformatted with prettier (whitespace only) and the gate was rerun. Percentiles are nearest-rank over every client-side response time, so they include the Docker Desktop port-forwarding hop. The two runs left 97,128 PENDING rows in the dev database and as many jobs waiting in the `events` queue (each run also completed about 50 requests server-side that were still in flight when autocannon stopped counting). Clear them before session 3 if the worker should not process them: `docker compose exec postgres psql -U eventflow -d eventflow -c "TRUNCATE events CASCADE"` and `docker compose exec redis redis-cli FLUSHDB`.


### Session 3: worker, n8n bridge and dead letters (29 Dec 2026)

**Built**

- Worker (`src/worker.ts`, `WorkerModule` -> `WorkerQueueModule`): BullMQ `Worker` on `events` (concurrency `WORKER_CONCURRENCY`, default 5) and on `maintenance` (concurrency 1), created by `WorkerRunner.start()`.
- `EventProcessor`, following the spec's WORKER section: load the event; skip if missing, SUCCEEDED, on another replay, or not in PENDING/RETRYING/PROCESSING (conditional `UPDATE ... RETURNING` to PROCESSING with `attempt_count`); POST to n8n; on success one transaction sets SUCCEEDED, `result`, `latency_ms`, `completed_at` and inserts the SUCCEEDED attempt row. On failure the FAILED attempt row (message, full stack, HTTP status, duration, start time) goes in the same transaction as the status change: RETRYING (then the error is rethrown so BullMQ backs off), or on an unrecoverable error or the last attempt DEAD plus the `dead_letters` row (`reason`, message, stack, `attempts_made`), then a `dead-event` job on `events-dlq` with the same job id, then `UnrecoverableError` so BullMQ stops. All of this runs inside the processor, not in a failed-event listener. Every status change is published on `eventflow:updates`. `payload._simulate` is stripped before the call when `DEMO_MODE=false`.
- `N8nClient`: `fetch` with `AbortSignal.timeout(N8N_TIMEOUT_MS)` covering the whole exchange, `redirect: 'manual'`. Timeout, network error, 5xx, 408 and 429 are retryable; any other non-200 status, a non-JSON 200 and a 200 failing `enrichResultSchema` (shared package) are unrecoverable. Messages quote up to 300 characters of the response body.
- Sweeper: job scheduler `sweep-pending` on `maintenance`, `every: 30000`. It re-adds PENDING events received more than 30 s ago (oldest first, 500 per sweep) through `EventsQueueProducer.enqueue`, i.e. under `{eventId}_{replayCount}`; BullMQ ignores the add when that job still exists. Demo cleanup: scheduler `demo-cleanup`, pattern `0 0 3 * * *` UTC, deletes events older than 24 h; upserted only when `DEMO_MODE=true` and removed otherwise (the job also re-checks). Both schedulers are upserted by every worker at boot with fixed ids, so two workers still leave one scheduler of each (tested).
- Graceful shutdown: on SIGTERM/SIGINT `WorkerRunner.stop()` calls `Worker.close()` (stops fetching at once, resolves when active jobs finish), then the metrics server closes, then `app.close()` closes the BullMQ queues, Prisma and Redis. Each step is logged (see Docker notes).
- Worker metrics on 9100 (`WorkerMetricsServer`): `eventflow_jobs_total{outcome=succeeded|retried|dead}`, `eventflow_job_duration_seconds{outcome}` (one attempt), `eventflow_queue_depth{state=waiting|active|delayed|failed}` (read from Redis on every scrape), `eventflow_dead_letters_total`, plus default process metrics. `GET /health` for the new compose healthcheck.
- API: `POST /api/events/:id/replay`. One SQL statement (CTE) does the conditional `DEAD -> PENDING` update with `replay_count + 1`, `attempt_count 0` (and clears `last_error`, `result`, `latency_ms`, `completed_at`) and stamps `dead_letters.replayed_at`; then the `events-dlq` job is removed, the new job enqueued, the update published. 202 `{eventId, status: "PENDING", replayCount}`, 409 when the event is not DEAD, 404 when it does not exist, 400 for a non-uuid id. Access: `ActionAccessGuard`, 10 per minute per IP (`rl:replay:{ip}`, fixed window, 429 with `Retry-After`) when `DEMO_MODE=true`, `Authorization: Bearer ADMIN_TOKEN` (constant-time compare) when false.
- n8n workflow: LLM branch and Slack branch (see the n8n section for the node order). Secret check and demo-failure check still come first.
- Scripts: `send-webhook.sh --simulate-fail`; `load-test.mjs` pauses the events queue during the run and afterwards deletes the run's events (cascade), their jobs and their `idem:` keys, then resumes the queue.
- Tests (Jest, 70 unit and integration tests, plus the 2 e2e tests): `test/worker.spec.ts` covers every case in the prompt (success; 500 x3 -> DEAD/MAX_ATTEMPTS with stack and one events-dlq job; 500 x2 then 200 -> attempt_count 3; 400 -> UNRECOVERABLE after one attempt; contract-breaking 200 -> UNRECOVERABLE; hang past the timeout -> retried; already SUCCEEDED -> no call, no change; replay -> SUCCEEDED, replay_count 1, replayed_at, empty DLQ; two simultaneous replays -> 202 + 409; replay of a non-DEAD event -> 409; sweeper picks up an orphan PENDING row in one tick; slow job finishes during shutdown) plus the demo rate limit, the fresh-PENDING sweeper case and the one-scheduler-for-two-workers case. Unit tests for the n8n client's classification, `_simulate` stripping and the admin-token branch of the guard.

**How attemptsMade counts (test/bullmq-semantics.spec.ts, bullmq 6.9.3)**

Inside the processor `job.attemptsMade` is the number of attempts already finished: 0 on the first run, then 1 and 2 (`attemptsStarted` is 1, 2, 3). After the job ends it counts the final attempt too: 3 after fail, fail, succeed, and 3 when all three fail. An `UnrecoverableError` on the first run fails the job after one run with `attemptsMade` 1. So the processor numbers the current attempt `attemptsMade + 1`, writes it to `attempt_count` and `event_attempts.attempt_no`, and treats `attemptsMade + 1 >= job.opts.attempts` as the last attempt.

**Credential decision**

`LLM_API_KEY` is an n8n Header Auth credential imported by n8n-init on every boot (details in the n8n section). Checked against the n8n 3.7.6 source of `import:credentials` in the image: it accepts a JSON array, encrypts a plain `data` object with the instance's encryption key, upserts by id and assigns new credentials to the owner's personal project (the same project the workflow is imported into). Verified end to end with a throwaway OpenAI-compatible server on the host (`LLM_API_KEY`/`LLM_BASE_URL` overridden in the shell for that run only, `.env` untouched): the request carried `Authorization: Bearer <key>`, a valid reply gave `scoredBy: "llm"`, and a non-JSON reply, a 500 and a hang past 5 s each fell back to rules with 200; a Slack URL that answered 200 gave `notified: true`, one that answered 500 or was unreachable gave `notified: false` and still 200. The temp credential file is not left in the n8n-init container. The status codes are unchanged (401 wrong secret, 500 demo failure, 200 contract body).
`SLACK_WEBHOOK_URL` stays on `$env`: an incoming-webhook URL is the request URL itself, and no n8n credential type supplies a URL to the HTTP Request node (Header/Query/Custom Auth only add headers, query parameters or body fields), so a credential would not fit naturally.

**New dependencies (exact)**

- Root (dev, for `scripts/load-test.mjs` cleanup): bullmq 6.9.3, ioredis 6.2.0, pg 8.23.1 (the versions the api already uses; no new packages in the lockfile).
- No new api or shared dependencies.

**New environment variables**: `WORKER_CONCURRENCY` (default 5; in `.env.example`, `.env` and compose). The api/worker schema now also validates `N8N_URL` (default `http://localhost:5678`), `N8N_SHARED_SECRET` (required, 16+ characters), `N8N_TIMEOUT_MS` (default 10000) and `WORKER_METRICS_PORT` (default 9100), which were already in `.env.example`. Test-only: `TEST_N8N_STUB_PORT` (default 5699). The n8n container gets `LLM_ENABLED` derived by compose and no longer gets `LLM_API_KEY`; n8n-init gets `LLM_API_KEY`.

**Differences from the spec and the build prompt, and why**

- The attempt row and the status change (RETRYING or DEAD + dead letter) are written in one transaction; the spec only requires DEAD and the dead letter together. Same result, fewer partial states.
- The final failure throws `UnrecoverableError` also when the cause was retryable and the attempts are used up, so BullMQ never retries a job whose event is already DEAD.
- A job is skipped (completes without calling n8n) when the event's `replay_count` differs from the job's, or when the event is DEAD; not only when it is SUCCEEDED. This keeps an old job (e.g. a stalled one from before a replay) from touching the new run.
- If an attempt row with the same `(event_id, replay_no, attempt_no)` already exists (a job that stalled after writing it and was re-run), the unique constraint makes that run throw; BullMQ retries and the next attempt number is free. Not handled further.
- Replay answers 404 for an unknown event and 400 for a malformed id; the spec lists only 202 and 409. The replay body is `{eventId, status: "PENDING", replayCount}` (`ReplayResponse` in shared); the spec gives no body.
- `eventflow_job_duration_seconds` and `eventflow_jobs_total` count attempts, not jobs (a job that fails twice then succeeds adds retried 2 and succeeded 1). `eventflow_queue_depth` has a `failed` state next to waiting, active and delayed.
- The sweeper re-adds with the existing job id as specified. An event left PENDING while its job sits in BullMQ's failed set (every attempt failed before the event was marked PROCESSING, e.g. Postgres down) is not recovered, because BullMQ ignores the add for a kept job id.
- The demo cleanup runs daily at 03:00 UTC. The spec says only "daily".
- `load-test.mjs` pauses the events queue for the run, which pauses every worker for that time (any real events received meanwhile wait until it ends).
- Gate step 6 holds a job in flight with `docker compose pause n8n` (connection accepted, no answer) and unpauses it 3 s after `docker compose stop worker`; a normal job takes about 50 ms with rules scoring, too short to stop the container in the middle.
- Gate step 8: `LLM_API_KEY` is empty in `.env`, so the gate shows `scoredBy: "rules"`. The LLM path was verified only against the throwaway OpenAI-compatible server above, not against a real provider.

### Session 4: dashboard, live stream and simulator (29 Dec 2026)

**Built**

- Read API: `GET /api/stats?window=24h` (also `1h`, `7d`; one SQL statement with `FILTER` and `percentile_disc(0.95)`, plus BullMQ `getJobCounts`), `GET /api/events` (filters `status`, `source`, `q`, keyset cursor, `limit` 1-100, default 50, 200-character `payloadPreview` = `left(payload::text, 200)`), `GET /api/events/:id` (full payload and result, attempts oldest first, latest dead letter), `GET /api/config` (`{demoMode}`). Response types and the list query schema live in `packages/shared`.
- `GET /api/stream` with Nest 12's `@Sse()`: one dedicated ioredis subscriber per API process (`StreamHub`), fanned out to every client; `event` messages (the row in list shape) and `stats` messages (leading-edge throttle, at most once per second, only after a change and only while a client is connected); `: heartbeat` comment every 15 s; Nest sets `X-Accel-Buffering: no` and the other SSE headers. A slot is taken in the handler and released by the `@SseSignal()` abort (Nest aborts it on every exit path, also when it never subscribes) or the Observable teardown; 503 above `STREAM_MAX_CLIENTS`. Open streams are completed in `onModuleDestroy`, so SIGTERM does not wait on them.
- `POST /api/simulate` (`{scenario}` only, `z.strictObject`): `fakeLead()` (name, business email, company, size, budget, message, `id` = new idempotency key `sim_<uuid>`), signed with the demo secret, POSTed to the API's own `/webhooks/demo` on the port the server actually listens on (`HttpAdapterHost`), with `X-Idempotency-Key` and the caller's `X-Request-Id`. `duplicate` sends the same signed request twice. Answers with the first delivery's status and `{scenario, eventId, deliveries: [{status, body}]}`; 502 if the ingestion endpoint does not answer. Demo mode: `ActionAccessGuard` (10 per minute per IP) plus a global daily cap in `rl:simulate-daily:{YYYY-MM-DD}` (429 with `Retry-After` until UTC midnight). Otherwise the admin token.
- CORS for `WEB_ORIGIN` (GET and POST, header `Content-Type`, exposes `Retry-After` and `X-Request-Id`), in `configureApp`.
- Every status change is now published in list shape: `EventSnapshot` gained `idempotencyKey` and `payloadPreview`; `markSucceeded`, `markRetrying`, `markDead` and `findForProcessing` became raw `UPDATE/SELECT ... RETURNING ${SNAPSHOT_RETURNING}` (still in the same transactions), and the ingestion insert returns the same columns. The stream forwards a message without reading Postgres, and the row equals what `GET /api/events` returns (tested).
- Web (one client-rendered page): header with Live / Reconnecting / Connecting from the stream, repository link, light/dark toggle (next-themes, system default); four cards; simulate bar with toasts (Duplicate shows both codes; 429 shows a plain rate-limit message); event log table with status/source selects, debounced search, Load more, Replay on DEAD rows; detail drawer (facts, dead letter, attempt timeline with expandable stack traces, payload and result JSON, Replay); `useEventStream` on the browser `EventSource` straight to `NEXT_PUBLIC_API_URL`, reopening after the browser gives up (e.g. a 503) and refetching the first page, stats and open drawer on every reconnect. Row logic (`src/lib/event-rows.ts`): update in place, ignore a snapshot older than the row (replay, then attempt, then state rank), insert only rows matching the active filter, drop rows that stop matching, never append past the loaded page while Load more remains. Empty, loading and error states for table, cards and drawer. `demoMode` false (or `/api/config` unreachable) hides Simulate and Replay and shows a read-only note.
- Tests: api 117 (was 73): `test/dashboard.spec.ts` (stats maths incl. zero events -> null, window edges, list order, microsecond cursor paging, filters, literal `q`, 400s, detail, config, CORS), `test/simulate.spec.ts` (valid 202, duplicate 202 then 200, downstream_failure, free-text 400s, 429 on the 11th call, daily cap, admin-token mode), `test/stream.spec.ts` (headers, event after ingest and after success, stats, throttle, cleanup on disconnect, 503 and slot release, test channel isolation), `src/stream/stream.hub.spec.ts` (fake timers: heartbeat, throttle, slots), `src/stats/success-rate.spec.ts`. Web 26 (Vitest): status badge, row logic and the hook with a fake EventSource, simulate bar.
- `scripts/dashboard-check.mjs` (Playwright, Chromium headless shell): gate step 8 and the README screenshots in `docs/screenshots/`.

**Test runner for web:** the installed Next.js 16.5.3 docs (`node_modules/next/dist/docs/app/guides/testing/`) give a Jest guide and a Vitest guide and recommend neither for unit/component tests. Vitest was chosen: its guide is written for this toolchain (Vitest 5, jsdom 31, Node 24.15+), it needs no Babel/SWC Jest transform, and it reads the ESM workspace package directly. One change from the guide: Vite 8 warns that the `vite-tsconfig-paths` plugin is superseded, so the config uses `resolve.tsconfigPaths: true` instead.

**Test traffic and the live dashboard:** Redis pub/sub ignores the db index. The channel is now config (`EVENT_UPDATES_CHANNEL`, default `eventflow:updates`, not set anywhere in compose or `.env`), and `test/test-env.ts` always sets it to `eventflow:test:updates` for every test file (API and worker in the same process). `test/stream.spec.ts` subscribes to both channels and checks that a test event never appears on `eventflow:updates`.

**Spec change (approved):** `GET /api/config` returns `{demoMode}` added to docs/SPEC.md, DASHBOARD API. No other spec edits.

**New dependencies (exact)**

- web: next-themes 0.4.6, sonner 2.0.8 (added by `shadcn add`), `@eventflow/shared` (workspace). Dev: vitest 5.1.2, @vitejs/plugin-react 6.4.0, jsdom 31.3.0, @testing-library/react 16.3.3, @testing-library/dom 10.4.2, @testing-library/user-event 14.6.15. shadcn components added: card, badge, table, select, input, sheet, sonner, skeleton.
- Root (dev): playwright 1.66.1 (browser: `pnpm exec playwright install chromium`, Chrome Headless Shell 161.0.8219.4).
- api: none (SSE is in @nestjs/common/core 12.7.6).

**New environment variables** (`.env.example`, `.env`, compose for api/worker): `STREAM_MAX_CLIENTS` (200), `SIMULATE_DAILY_CAP` (500). `WEB_ORIGIN` (already in `.env.example` and compose) is now read by the api. `EVENT_UPDATES_CHANNEL` is documented commented-out; leave it unset.

**Differences from the spec and the build prompt, and why**

- `successRate` is a fraction 0-1 (the UI formats it as a percentage); null when succeeded + dead is 0. `total`, `succeeded`, `dead` and `p95LatencyMs` count events *received* inside the window; `p95LatencyMs` is the nearest-rank 95th percentile of `latency_ms` of SUCCEEDED events (null if none). `queue` is waiting/active/delayed of the `events` queue. `dlqCount` is the number of events currently DEAD whatever their age (equal to open dead letters), taken from Postgres rather than the `events-dlq` job count, because the demo cleanup deletes old events but not their DLQ jobs and the database is the truth. `window` accepts `1h`, `24h`, `7d`.
- `q` matches the start of the event id (case-insensitive) or any part of the idempotency key (ILIKE, wildcards escaped). Empty filter values count as absent. 400 for an unknown status or source, a bad limit or a cursor the API did not issue.
- `GET /api/events/:id` returns the most recent dead letter (`deadLetter`, with `replayedAt`), not every one.
- Simulate answers with the HTTP status of the first delivery (202 for a new event) and all deliveries in the body. The daily cap counts calls, not webhooks, and uses the `rl:` prefix (`rl:simulate-daily:{date}`) as a demo-mode rate-limit counter.
- The stream pushes stats for the 24 h window (the cards). It sends no stats on connect; the dashboard fetches `/api/stats` itself. Stats can merge several changes (e.g. DEAD, replay PENDING and SUCCEEDED inside one second give one stats message).
- Messages can arrive out of order (the API publishes PENDING after enqueueing; the worker's PROCESSING can be first). The web row logic ignores older snapshots instead of the API reordering them.
- `scripts/dashboard-check.mjs` starts Chromium with `--host-resolver-rules=MAP localhost 127.0.0.1`: on this machine another project's `next dev` listens on `[::1]:3000`, so `localhost:3000` reached it instead of the Docker-published web container. The page origin stays `http://localhost:3000`, matching `WEB_ORIGIN`.
- Fixed a session 1 scaffold bug: `globals.css` had `--font-sans: var(--font-sans)` (circular), so the page fell back to a serif font; it now points at `--font-geist-sans`.
- Gate steps 6 and 8 share one rate-limit bucket (the browser and curl both reach the API from the Docker gateway IP, 192.168.65.1). Before step 6 and again before step 8 the gate deleted the `rl:simulate:*` (and before step 8 `rl:replay:*`) keys; the daily key was left alone.

### Session 5: end-to-end tests, CI and case-study README (29 Dec 2026)

**Built**

- e2e suite against the running Docker stack (`pnpm --filter @eventflow/api test:e2e`, `test/jest-e2e.json`): `ingestion.e2e-spec.ts` (happy path to SUCCEEDED with a contract-valid result within 10 s; duplicate 202 then 200 with one row; 50 identical concurrent requests -> one 202, 49 x 200, one row, one completed job with `attemptsMade` 1 and one attempt row), `recovery.e2e-spec.ts` (`downstream_failure` through `/api/simulate` -> DEAD with three FAILED attempts, stacks, MAX_ATTEMPTS dead letter and the events-dlq job, then Replay -> SUCCEEDED and the DLQ job removed; a PENDING row inserted straight into Postgres with no job -> SUCCEEDED by the sweeper within 60 s), `stream.e2e-spec.ts` (PENDING before SUCCEEDED, SUCCEEDED last, on `/api/stream`), `security.e2e-spec.ts` (bad signature, 301 s old timestamp, unknown source, 260 KB body; no rows), `app.e2e-spec.ts` (now checks the stack: api health and readiness, worker health, demo mode). Every file deletes its own events, idempotency keys and BullMQ jobs; everything polls with `waitFor`. The old in-process `app.e2e-spec.ts` (health against the test database) was replaced.
- CI: `.github/workflows/ci.yml`. Job `check` (Postgres 19 and Redis 8.12 service containers, `cp .env.example .env`, `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`, `pnpm -r build`) and job `e2e` (`cp .env.example .env`, `docker compose up -d --build`, wait for worker and api readiness, install, `test:e2e`, logs on failure, `down -v`). Node 24.24.0 via actions/setup-node v7.2.0, pnpm from `packageManager` via pnpm/action-setup v6.1.1, actions/checkout v7.0.1, all pinned to exact tags. minimumReleaseAge untouched. Checked with actionlint 1.7.7 (Docker image), not yet run on GitHub.
- README.md rewritten as the case study (sections 1-9 of the prompt), with placeholders for the live demo URL and the Loom link. docs/loom-script.md (272 spoken words, 0:00-2:00). Screenshots in `docs/screenshots` regenerated with `scripts/dashboard-check.mjs` on the clean stack.
- Scripts: `scripts/measure-latency.mjs` (received -> SUCCEEDED for a defined batch), `scripts/check-mermaid.mjs` (gate step 4), `scripts/check-links.mjs` (gate step 5).

**Bugs fixed**

- n8n-init re-ran next to a live n8n (reported in session 4, Docker notes). `docker compose up` on a running stack and `docker compose start <svc>` restart exited one-shots, and n8n-init then wrote to SQLite while the server held it. Fix: the n8n container's entrypoint is now `tini -- /bin/sh /scripts/n8n-server.sh`, which takes an exclusive `flock` on `/home/node/.n8n/eventflow-n8n.lock` (fd 9, inherited by n8n through `exec`, released by the kernel when n8n exits, also on a crash) and then execs the image's `/docker-entrypoint.sh`. n8n-init takes the same lock with `flock -n` before writing anything and exits 0 with `the n8n server is running, skipping the import (nothing written)` when it is held; the server blocks on the lock while n8n-init imports. Proven on a clean stack: `docker compose up -d` on the running stack -> skip message, webhook 200/401/500; `docker compose restart n8n` -> n8n-init not run, webhook 200/401/500; `docker compose down` + `up -d` (volumes kept) -> import and publish, webhook 200/401/500; `docker compose up -d --force-recreate n8n-init n8n` -> compose stops the old n8n first, n8n-init gets the lock and imports.
- n8n-init failed on every new n8n database since session 3 (`No active encryption key found`, n8n-init exit 1, so n8n and the worker never started after `docker compose down -v`). n8n 3.7.6 seeds its data encryption key only in the server commands (`seedsInstanceIdentity` in `dist/commands/start.js`, `webhook.js`, `worker.js`), never in `import:credentials`. Sessions 3 and 4 never booted from an empty volume, so it was not seen. Fix: when the import output contains that message, n8n-init starts `n8n start` once inside its own container, waits for `/healthz/readiness` (11 s here), stops it, and imports again. Also, `import:credentials` exits 1 on that error, so the script now checks the output whatever the exit status.

**Gate results (recorded in the session report):** step 1 green (api 117 tests, web 26); step 2 green from `down -v` (14 e2e tests); step 3 three consecutive runs green, no flaky test; step 4 two Mermaid blocks rendered with mermaid 13.0.0; step 5 30/30 relative links; step 7 boot from an exact copy of `.env.example` healthy in 66 s and the e2e suite green against it, then the real `.env` restored (it is gitignored and was not changed). The `change-me` placeholders pass the env validation (all secrets are 16+ characters), so `.env.example` was not changed.

**Measured (README section 6)**

- Load test, same settings as session 2 (`pnpm load-test --duration 20 --connections 50`, stack in Docker, `LOG_LEVEL=info`): run 1 36,740 requests all 202, 1,834.2 req/s, p50 22.71 ms, p95 54.27 ms, p99 83.52 ms, max 646.99 ms; run 2 37,893, 1,889.9 req/s, p50 21.97, p95 48.50, p99 112.39, max 326.50. Lower than session 2's 2,355 req/s / p95 37.50 ms on the same machine; not investigated.
- Received -> SUCCEEDED (`node scripts/measure-latency.mjs --count 200 --rate 10`, three batches of 200 after the gate's e2e runs): p50 36 / 32 / 30 ms, p95 455 / 85 / 68 ms, p99 721 / 121 / 534 ms, max 799 / 198 / 642 ms; median receipt -> job pickup 2 ms. A batch of 200 at 20/s a few minutes after the restart had p50 3,449 ms and p95 5,095 ms: n8n's response time varies a lot (SQLite, defaults, untuned) and is what limits processing. The dashboard's p95 of about 18 s in session 4 came from replayed and outage events; it is not a processing figure.

**New dependencies (exact):** root dev: mermaid 13.0.0 (for `scripts/check-mermaid.mjs`, rendered in the Playwright Chromium already installed). No api, web or shared dependencies.

**Differences from the spec and the build prompt, and why**

- The e2e crash-recovery test inserts the orphan row with `received_at = now() - 31 s` (stored before the crash). The sweeper only re-adds PENDING events older than 30 s, so a row stamped `now()` would need up to 60 s plus processing, right at the prompt's 60 s bound.
- The stream test accepts PROCESSING before PENDING (session 4: the api publishes after the enqueue, as the spec's flow orders it, so the worker can win the race). It requires PENDING before SUCCEEDED and SUCCEEDED last.
- Gate step 4 uses the `mermaid` library in headless Chromium (what the Mermaid CLI does internally) instead of `@mermaid-js/mermaid-cli`, which would pull Puppeteer and a second Chrome download behind a build script.
- `test/wait.ts` and `test/signing.ts` hold `waitFor`/`sleep` and `signedHeaders`, re-exported from the old helpers, so the e2e suite loads no Nest module.
- No spec changes this session.

**Known limits**

- At-least-once delivery: the n8n workflow does not deduplicate on `eventId`, so a timeout after the Slack post can post twice.
- The sweeper does not recover a PENDING event whose job sits in BullMQ's failed set (session 3).
- n8n processing latency is noisy (see Measured); n8n runs on SQLite with default settings and no tuning.
- The CI workflow has not run on GitHub yet; first push will tell.
- The LLM path was verified only against a local stand-in server (session 3); every measurement used rules scoring.
- Live demo and Loom are placeholders in the README (deployment is a later session).
