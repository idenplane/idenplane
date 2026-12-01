-- Protecting an API (0.19.0).
--
-- 1. A client can be a resource server: its resource identifier is the
--    RFC 8707 `resource` value that names it, unique in the realm. Existing
--    clients have none, so their tokens do not change.
-- 2. Authorization codes and refresh tokens remember the resources they were
--    issued for, so the code exchange and every refresh keep the audience.
-- 3. The client scopes a client may be granted are cached in each process
--    (CachedLookupsService.clientScopes): assigning or removing one announces
--    'scopes', as changes to the scopes and their mappers already do.

ALTER TABLE "clients" ADD COLUMN "resource_identifier" TEXT;
CREATE UNIQUE INDEX "clients_realm_id_resource_identifier_key"
  ON "clients"("realm_id", "resource_identifier");

ALTER TABLE "authorization_codes" ADD COLUMN "resource" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "refresh_tokens" ADD COLUMN "resource" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE TRIGGER client_default_scopes_claims_notify
  AFTER INSERT OR UPDATE OR DELETE ON "client_default_scopes"
  FOR EACH STATEMENT EXECUTE FUNCTION idenplane_claims_notify_all('scopes');
CREATE TRIGGER client_optional_scopes_claims_notify
  AFTER INSERT OR UPDATE OR DELETE ON "client_optional_scopes"
  FOR EACH STATEMENT EXECUTE FUNCTION idenplane_claims_notify_all('scopes');
