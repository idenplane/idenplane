-- The representation is supplied by the caller. Keep the verified client
-- apart from it, including on deletes that have no representation.
ALTER TABLE "admin_events" ADD COLUMN "delegation" JSONB;
