ALTER TABLE "clients"
  ADD COLUMN "require_signed_request_object" BOOLEAN NOT NULL DEFAULT false;

-- FAPI 2.0 Security Profile §5.3.2 requires expires_in to be below 600 seconds.
UPDATE "realms"
SET "par_request_uri_lifespan" = 599
WHERE "par_request_uri_lifespan" > 599;
