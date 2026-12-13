ALTER TABLE "users" ADD COLUMN "federation_disabled" BOOLEAN;
ALTER TABLE "webhook_deliveries" ADD COLUMN "event_id" TEXT;
CREATE INDEX "webhook_deliveries_event_id_webhook_id_idx"
ON "webhook_deliveries"("event_id", "webhook_id");
