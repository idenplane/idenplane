-- SAML Single Logout and IdP-initiated SSO (0.23.0), Idenplane as SAML IdP.
--
-- saml_service_providers gains:
--   slo_binding                    how LogoutRequest/LogoutResponse reach slo_url
--   frontchannel_logout            whether the SP takes part in Single Logout
--   signature_algorithm            rsa-sha256 (as before) or rsa-sha512
--   idp_initiated_sso_enabled      IdP-initiated SSO, off for every SP (opt-in)
--   idp_initiated_sso_url_name     the {name} of /protocol/saml/clients/{name}
--   idp_initiated_sso_relay_state  the default RelayState of that link
--
-- saml_session_participants: the service providers a browser SSO session
-- signed in to over SAML, with the NameID and SessionIndex each was sent.
-- Single Logout reads it to know whom to log out; it goes with the session.

-- AlterTable
ALTER TABLE "saml_service_providers" ADD COLUMN     "frontchannel_logout" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "idp_initiated_sso_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "idp_initiated_sso_relay_state" TEXT,
ADD COLUMN     "idp_initiated_sso_url_name" TEXT,
ADD COLUMN     "signature_algorithm" TEXT NOT NULL DEFAULT 'rsa-sha256',
ADD COLUMN     "slo_binding" TEXT NOT NULL DEFAULT 'redirect';

-- CreateTable
CREATE TABLE "saml_session_participants" (
    "id" TEXT NOT NULL,
    "login_session_id" TEXT NOT NULL,
    "sp_id" TEXT NOT NULL,
    "name_id" TEXT NOT NULL,
    "name_id_format" TEXT NOT NULL,
    "session_index" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "saml_session_participants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "saml_session_participants_sp_id_idx" ON "saml_session_participants"("sp_id");

-- CreateIndex
CREATE UNIQUE INDEX "saml_session_participants_login_session_id_sp_id_key" ON "saml_session_participants"("login_session_id", "sp_id");

-- CreateIndex
CREATE UNIQUE INDEX "saml_service_providers_realm_id_idp_initiated_sso_url_name_key" ON "saml_service_providers"("realm_id", "idp_initiated_sso_url_name");

-- AddForeignKey
ALTER TABLE "saml_session_participants" ADD CONSTRAINT "saml_session_participants_login_session_id_fkey" FOREIGN KEY ("login_session_id") REFERENCES "login_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saml_session_participants" ADD CONSTRAINT "saml_session_participants_sp_id_fkey" FOREIGN KEY ("sp_id") REFERENCES "saml_service_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
