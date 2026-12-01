-- Home-realm discovery and automatic membership for organizations.
-- Both are off for existing organizations (and new ones) until an admin
-- turns them on.
ALTER TABLE "organizations" ADD COLUMN "sso_redirect_by_email_domain" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "organizations" ADD COLUMN "auto_assign_members" BOOLEAN NOT NULL DEFAULT false;

-- The realm identity provider an organization SSO connection signs in through.
ALTER TABLE "organization_sso_connections" ADD COLUMN "identity_provider_alias" TEXT;
