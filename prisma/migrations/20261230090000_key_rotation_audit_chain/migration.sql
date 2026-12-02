-- Scheduled signing key rotation (realms/signing-key-schedule.ts).
-- Existing realms keep rotating by hand only: the columns are added with 0
-- (off), then the default becomes 90 days for realms created from now on.
ALTER TABLE "realms" ADD COLUMN "signing_key_rotation_days" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "signing_key_pre_publish_hours" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN "signing_key_retain_days" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "realms" ALTER COLUMN "signing_key_rotation_days" SET DEFAULT 90;

-- A key published ahead of its use is not active until activates_at.
ALTER TABLE "realm_signing_keys" ADD COLUMN "activates_at" TIMESTAMP(3);

-- Tamper-evident admin events (events/admin-event-chain.ts): every row gets
-- a position in its realm's chain and a hash over the row before it.
ALTER TABLE "admin_events" ADD COLUMN "seq" BIGINT,
ADD COLUMN "prev_hash" TEXT,
ADD COLUMN "hash" TEXT;

-- CreateTable
CREATE TABLE "admin_event_chains" (
    "realm_id" TEXT NOT NULL,
    "last_seq" BIGINT NOT NULL DEFAULT 0,
    "sealed_seq" BIGINT NOT NULL DEFAULT 0,
    "head_hash" TEXT,
    "anchor_seq" BIGINT NOT NULL DEFAULT 0,
    "anchor_hash" TEXT,
    "legacy_next" BIGINT NOT NULL DEFAULT 1,
    "legacy_end" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_event_chains_pkey" PRIMARY KEY ("realm_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admin_events_realm_id_seq_key" ON "admin_events"("realm_id", "seq");

-- AddForeignKey
ALTER TABLE "admin_event_chains" ADD CONSTRAINT "admin_event_chains_realm_id_fkey" FOREIGN KEY ("realm_id") REFERENCES "realms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The rows written before the chain keep their place in it: positions
-- 1..n of each realm are reserved for them, and events written from now on
-- come after. The rows themselves are not touched here (one aggregate read):
-- the backfill (AdminEventChainService) numbers and hashes them after the
-- application has started, a batch per transaction.
INSERT INTO "admin_event_chains" ("realm_id", "last_seq", "legacy_end")
SELECT "realm_id", COUNT(*), COUNT(*) FROM "admin_events" GROUP BY "realm_id";
