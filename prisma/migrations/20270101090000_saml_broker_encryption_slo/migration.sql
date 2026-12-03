-- SAML identity providers (Idenplane as the service provider): encrypted
-- assertions and Single Logout (0.24.0).
--
-- saml_broker_encryption_keys: the SP encryption key pair of a provider, made
-- on first use (its SP metadata, or the first encrypted assertion). The
-- private key is encrypted at rest with the stored-secrets key.
--
-- saml_broker_sessions: the NameID, its Format and the SessionIndex of a
-- sign-in through a provider with a Single Logout URL, attached to the SSO
-- session it created (and deleted with it), so signing out can send the IdP
-- a LogoutRequest and the IdP's own LogoutRequest finds the session to end.
--
-- New settings in identity_providers.saml_config (JSON, defaults applied on
-- read): wantAssertionsEncrypted (false), allowRsa15KeyTransport (false),
-- sloBinding ('redirect'). Existing sloUrl values are cleared (below).

-- CreateTable
CREATE TABLE "saml_broker_encryption_keys" (
    "id" TEXT NOT NULL,
    "identity_provider_id" TEXT NOT NULL,
    "private_key" TEXT NOT NULL,
    "certificate" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saml_broker_encryption_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saml_broker_sessions" (
    "id" TEXT NOT NULL,
    "identity_provider_id" TEXT NOT NULL,
    "login_session_id" TEXT,
    "binding_hash" TEXT,
    "external_user_id" TEXT NOT NULL,
    "name_id" TEXT NOT NULL,
    "name_id_format" TEXT,
    "name_qualifier" TEXT,
    "sp_name_qualifier" TEXT,
    "session_index" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saml_broker_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "saml_broker_encryption_keys_identity_provider_id_key" ON "saml_broker_encryption_keys"("identity_provider_id");

-- CreateIndex
CREATE UNIQUE INDEX "saml_broker_sessions_binding_hash_key" ON "saml_broker_sessions"("binding_hash");

-- CreateIndex
CREATE INDEX "saml_broker_sessions_identity_provider_id_name_id_idx" ON "saml_broker_sessions"("identity_provider_id", "name_id");

-- CreateIndex
CREATE INDEX "saml_broker_sessions_login_session_id_idx" ON "saml_broker_sessions"("login_session_id");

-- CreateIndex
CREATE INDEX "saml_broker_sessions_expires_at_idx" ON "saml_broker_sessions"("expires_at");

-- AddForeignKey
ALTER TABLE "saml_broker_encryption_keys" ADD CONSTRAINT "saml_broker_encryption_keys_identity_provider_id_fkey" FOREIGN KEY ("identity_provider_id") REFERENCES "identity_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saml_broker_sessions" ADD CONSTRAINT "saml_broker_sessions_identity_provider_id_fkey" FOREIGN KEY ("identity_provider_id") REFERENCES "identity_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saml_broker_sessions" ADD CONSTRAINT "saml_broker_sessions_login_session_id_fkey" FOREIGN KEY ("login_session_id") REFERENCES "login_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Single Logout starts once a provider has an sloUrl. Until now sloUrl was
-- stored only (IdP metadata import filled it in), and the IdP may not know
-- Idenplane's SP logout endpoint: existing values are cleared, so nothing
-- changes at sign-out until an admin sets the URL again.
UPDATE "identity_providers"
SET "saml_config" = jsonb_set("saml_config", '{sloUrl}', 'null'::jsonb)
WHERE "provider_type" = 'saml'
  AND jsonb_typeof("saml_config") = 'object'
  AND "saml_config" ? 'sloUrl'
  AND "saml_config"->'sloUrl' <> 'null'::jsonb;
