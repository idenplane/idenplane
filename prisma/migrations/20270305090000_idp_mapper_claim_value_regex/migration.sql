-- Identity provider mappers: claimValue as a regular expression (0.26.0).
ALTER TABLE "identity_provider_mappers" ADD COLUMN "claim_value_regex" BOOLEAN NOT NULL DEFAULT false;
