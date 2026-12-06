-- Pushed authorization requests, RFC 9126 (0.29.0).
-- Requiring PAR is off for every realm and every client, new or existing:
-- clients that send a plain authorization request keep working until an
-- admin turns it on. A pushed request_uri is valid for 60 seconds by default.
ALTER TABLE "realms" ADD COLUMN "require_pushed_authorization_requests" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "realms" ADD COLUMN "par_request_uri_lifespan" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "clients" ADD COLUMN "require_pushed_authorization_requests" BOOLEAN NOT NULL DEFAULT false;
