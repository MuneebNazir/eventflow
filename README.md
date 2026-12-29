# EventFlow

A fault-tolerant webhook ingestion and AI automation engine.

EventFlow receives signed webhooks, stores them, processes each one through an n8n workflow with retries, parks permanent failures as dead letters, and shows everything on a live dashboard with one-click replay.

It is built to handle three failures:

- **Duplicate deliveries.** Idempotency is enforced by a Postgres unique constraint, with Redis `SET NX` as the fast path.
- **A failing downstream.** Retries use exponential backoff. Permanent failures become dead letters that keep the error and stack trace, and can be replayed.
- **A crash mid-flight.** A sweeper re-queues events that were stored but never enqueued.

## Stack

NestJS API and worker (one image, two entrypoints), BullMQ on Redis, PostgreSQL with Prisma, n8n for the enrichment and AI scoring step, and a Next.js dashboard fed by server-sent events. Everything runs from one `docker compose up --build`.

## Status

Work in progress, built in five stages on the `dev` branch. A full write-up with architecture diagrams, design trade-offs and measured results will replace this README when the build is complete.
