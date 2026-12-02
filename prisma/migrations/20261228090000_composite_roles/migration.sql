-- Composite roles: a realm or client role can contain other roles of the
-- same realm. Holding the parent grants every child, transitively.

-- CreateTable
CREATE TABLE "role_composites" (
    "id" TEXT NOT NULL,
    "parent_role_id" TEXT NOT NULL,
    "child_role_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_composites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "role_composites_child_role_id_idx" ON "role_composites"("child_role_id");

-- CreateIndex
CREATE UNIQUE INDEX "role_composites_parent_role_id_child_role_id_key" ON "role_composites"("parent_role_id", "child_role_id");

-- AddForeignKey
ALTER TABLE "role_composites" ADD CONSTRAINT "role_composites_parent_role_id_fkey" FOREIGN KEY ("parent_role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_composites" ADD CONSTRAINT "role_composites_child_role_id_fkey" FOREIGN KEY ("child_role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A role never contains itself. Longer cycles are refused by the admin API
-- and ignored by role resolution.
ALTER TABLE "role_composites" ADD CONSTRAINT "role_composites_not_self" CHECK ("parent_role_id" <> "child_role_id");

-- Every user's cached grants may change with a composite (see the
-- user_claims_cache_triggers migration): announce it like group_roles.
CREATE TRIGGER role_composites_claims_notify
  AFTER INSERT OR UPDATE OR DELETE ON "role_composites"
  FOR EACH STATEMENT EXECUTE FUNCTION idenplane_claims_notify_all('grants');
