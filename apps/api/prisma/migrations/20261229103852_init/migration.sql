-- CreateEnum
CREATE TYPE "event_status" AS ENUM ('PENDING', 'PROCESSING', 'RETRYING', 'SUCCEEDED', 'DEAD');

-- CreateTable
CREATE TABLE "events" (
    "id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "event_type" TEXT,
    "payload" JSONB NOT NULL,
    "status" "event_status" NOT NULL DEFAULT 'PENDING',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "replay_count" INTEGER NOT NULL DEFAULT 0,
    "result" JSONB,
    "last_error" TEXT,
    "latency_ms" INTEGER,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_attempts" (
    "id" BIGSERIAL NOT NULL,
    "event_id" UUID NOT NULL,
    "replay_no" INTEGER NOT NULL,
    "attempt_no" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "http_status" INTEGER,
    "error_message" TEXT,
    "error_stack" TEXT,
    "duration_ms" INTEGER NOT NULL,
    "started_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "event_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dead_letters" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "error_message" TEXT NOT NULL,
    "error_stack" TEXT,
    "attempts_made" INTEGER NOT NULL,
    "failed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replayed_at" TIMESTAMPTZ,

    CONSTRAINT "dead_letters_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "events_received_at_idx" ON "events"("received_at" DESC);

-- CreateIndex
CREATE INDEX "events_status_received_at_idx" ON "events"("status", "received_at" DESC);

-- CreateIndex
CREATE INDEX "events_source_received_at_idx" ON "events"("source", "received_at" DESC);

-- AddUniqueConstraint (a table constraint, as in docs/SPEC.md; ingestion relies on it)
ALTER TABLE "events" ADD CONSTRAINT "events_source_idempotency_key_key" UNIQUE ("source", "idempotency_key");

-- AddUniqueConstraint
ALTER TABLE "event_attempts" ADD CONSTRAINT "event_attempts_event_id_replay_no_attempt_no_key" UNIQUE ("event_id", "replay_no", "attempt_no");

-- CreateIndex
CREATE INDEX "dead_letters_event_id_idx" ON "dead_letters"("event_id");

-- AddForeignKey
ALTER TABLE "event_attempts" ADD CONSTRAINT "event_attempts_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dead_letters" ADD CONSTRAINT "dead_letters_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Check constraints (raw SQL: the Prisma schema cannot express them)
ALTER TABLE "event_attempts" ADD CONSTRAINT "event_attempts_outcome_check" CHECK ("outcome" IN ('SUCCEEDED', 'FAILED'));

ALTER TABLE "dead_letters" ADD CONSTRAINT "dead_letters_reason_check" CHECK ("reason" IN ('MAX_ATTEMPTS', 'UNRECOVERABLE'));
