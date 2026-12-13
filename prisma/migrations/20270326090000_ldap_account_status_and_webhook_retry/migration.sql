ALTER TABLE "users" ADD COLUMN "federation_disabled" BOOLEAN;
ALTER TABLE "webhook_deliveries" ADD COLUMN "event_id" TEXT;
