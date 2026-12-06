-- ES256 and EdDSA token signing (0.29.0).
-- A realm can hold signing keys of several algorithms (RS256, ES256,
-- EdDSA); realm_signing_keys.algorithm already says which. Every realm,
-- existing or new, keeps signing with RS256 until an admin chooses another
-- algorithm, so nothing changes for existing clients and libraries.
ALTER TABLE "realms" ADD COLUMN "default_signing_alg" TEXT NOT NULL DEFAULT 'RS256';

-- A client's own choice for its ID tokens (and logout tokens) and access
-- tokens; null takes the realm's default.
ALTER TABLE "clients" ADD COLUMN "id_token_signed_response_alg" TEXT;
ALTER TABLE "clients" ADD COLUMN "access_token_signed_response_alg" TEXT;

-- Each algorithm's current key is its newest active key.
CREATE INDEX "realm_signing_keys_realm_id_algorithm_active_idx" ON "realm_signing_keys"("realm_id", "algorithm", "active");
