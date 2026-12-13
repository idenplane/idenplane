-- Verification and reset links prove control of the address they were sent to.
-- Cover every writer, including broker profile sync and LDAP sync.
ALTER TABLE "verification_tokens" ADD COLUMN "email_hash" TEXT;

-- Keep address changes and mail-token issuance from scanning the token table.
CREATE INDEX "verification_tokens_user_id_type_idx"
ON "verification_tokens" ("user_id", "type");

CREATE FUNCTION revoke_user_email_links() RETURNS trigger AS $$
BEGIN
  DELETE FROM "verification_tokens"
  WHERE "user_id" = NEW."id"
    AND "type" IN ('password_reset', 'email_verification', 'email_verification_used');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_revoke_email_links
AFTER UPDATE OF "email" ON "users"
FOR EACH ROW
WHEN (OLD."email" IS DISTINCT FROM NEW."email")
EXECUTE FUNCTION revoke_user_email_links();
