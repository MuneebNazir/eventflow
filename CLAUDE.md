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
  - `src/queue`: BullMQ via `@nestjs/bullmq`, queue names and job id helper in `queue.constants.ts`, `EventsQueueProducer`.
  - `src/metrics`: per-app prom-client registry, `GET /metrics`. `src/health`: `GET /health`, `GET /health/ready`.
  - `test/`: integration tests against the compose Postgres and Redis (`*.spec.ts`, run by `pnpm test`) and `*.e2e-spec.ts` (`test:e2e`).
- `apps/web`: Next.js 16 App Router, Tailwind CSS 4, shadcn/ui (`components.json`, components in `src/components/ui`). Built as `output: "standalone"`.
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
| `pnpm test` / `pnpm -r test` | Unit tests (Jest in api) |
| `pnpm --filter @eventflow/api dev:worker` | Run the worker locally in watch mode |
| `pnpm --filter @eventflow/api prisma:migrate:dev --name <name>` | Create and apply a migration against the compose Postgres (uses `DATABASE_URL` from the root `.env`) |
| `pnpm --filter @eventflow/api test` | Unit and integration tests. Needs Postgres and Redis from compose; uses `TEST_DATABASE_URL` (created and migrated automatically) and `TEST_REDIS_URL` (db index 1, flushed per test) |
| `pnpm --filter @eventflow/api test --reporters=default --verbose` | Same, listing every test name. Jest 30 switches to a terse "agent" reporter when it detects an AI agent's env vars (`CLAUDECODE`, `AI_AGENT`, ...) |
| `pnpm --filter @eventflow/api test:e2e` | e2e suite (`test/*.e2e-spec.ts`), same test database |
| `scripts/send-webhook.sh [--source demo\|crm] [--key KEY] [--bad-signature] [--url URL]` | Sign a sample lead with openssl and POST it with curl; prints body and status |
| `pnpm load-test [--duration 20] [--connections 50]` | `scripts/load-test.mjs`: autocannon, unique signed bodies, prints p50/p90/p95/p99 |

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

API endpoints so far: `POST /webhooks/:source`, `GET /health`, `GET /health/ready`, `GET /metrics`.

## Docker notes

- Start order: postgres and redis (healthchecks) -> migrate (one-shot `prisma migrate deploy`) -> api (healthcheck on `/health`) and worker -> web. n8n-init (one-shot) -> n8n (healthcheck on `/healthz/readiness`) -> worker.
- api and worker share the image `eventflow-api:local` (`docker/api.Dockerfile`, target `runtime`); only the command differs. migrate uses the `migrate` target, which still has the Prisma CLI.
- Every Node container runs `node` directly as PID 1's command (no pnpm or npm wrapper), so SIGTERM reaches the app. `stop_grace_period` is 30s.
- Inside compose, services reach each other by service name (`postgres`, `redis`, `n8n`). The host-side URLs in `.env` (`DATABASE_URL`, `REDIS_URL`, `N8N_URL`) are for tools run on the host.
- `NEXT_PUBLIC_*` variables are baked into the web image at build time. Rebuild web after changing them.

## n8n

- Image `n8nio/n8n:3.7.6`, data in SQLite on the `n8n_data` volume.
- `docker/n8n-init.sh` runs `n8n import:workflow` then `n8n publish:workflow --id=EvFlwEnrich00001` on every boot. Import overwrites the stored copy and leaves it unpublished; publish makes it live. It runs before the n8n server starts, so both never write to SQLite at once.
- The workflow reads the shared secret with `$env.N8N_SHARED_SECRET`. n8n blocks `$env` by default, so the n8n container sets `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` and receives only the variables the workflow needs. Trade-off: anyone who can edit workflows in this n8n instance can read those variables. n8n is not exposed publicly.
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

