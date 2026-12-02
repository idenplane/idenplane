-- Organization admin portal.
--
-- org_admin_portal_enabled: owners and admins of an organization manage it
--   from the account console (members, invitations, domains, SSO, MFA).
--   A new setting never changes an existing realm: realms that exist at the
--   upgrade get it off, realms created afterwards get it on.
-- managed_identity_provider: the SSO connection's identity provider was
--   made by the portal and belongs to the organization.

-- AlterTable
ALTER TABLE "realms" ADD COLUMN "org_admin_portal_enabled" BOOLEAN NOT NULL DEFAULT false;

-- New realms: on.
ALTER TABLE "realms" ALTER COLUMN "org_admin_portal_enabled" SET DEFAULT true;

-- AlterTable
ALTER TABLE "organization_sso_connections" ADD COLUMN "managed_identity_provider" BOOLEAN NOT NULL DEFAULT false;
