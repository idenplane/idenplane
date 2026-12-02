-- Per-application access rules for forward auth: the realm roles
-- (`<clientId>:<role>` for a client role) and groups a user needs to pass
-- `verify`. Empty for every existing application, which keeps letting in
-- any enabled user of the realm.
ALTER TABLE "proxy_applications" ADD COLUMN "allowed_roles" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "proxy_applications" ADD COLUMN "allowed_groups" TEXT[] DEFAULT ARRAY[]::TEXT[];
