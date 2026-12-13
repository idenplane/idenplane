-- Keep address changes and mail-token issuance from scanning the token table.
CREATE INDEX CONCURRENTLY "verification_tokens_user_id_type_idx"
ON "verification_tokens" ("user_id", "type");
