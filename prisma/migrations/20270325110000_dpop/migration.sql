-- DPoP sender-constrained tokens, RFC 9449 (0.29.0). Everything is off for
-- existing and new realms and clients alike: a client opts in by sending
-- DPoP proofs, and an admin may then require them.

-- RFC 9449 §5.2 dpop_bound_access_tokens: the client must send a proof.
ALTER TABLE "clients" ADD COLUMN "dpop_bound_access_tokens" BOOLEAN NOT NULL DEFAULT false;

-- RFC 9449 §8: the realm's token endpoint requires a server-issued nonce.
ALTER TABLE "realms" ADD COLUMN "dpop_nonce_required" BOOLEAN NOT NULL DEFAULT false;

-- A public client's refresh token is bound to its DPoP key (§5).
ALTER TABLE "refresh_tokens" ADD COLUMN "cnf_jkt" TEXT;

-- An authorization code bound to a DPoP key by dpop_jkt (§10).
ALTER TABLE "authorization_codes" ADD COLUMN "dpop_jkt" TEXT;

-- The jti replay check of DPoP proofs when Redis is not available (§11.1).
CREATE TABLE "dpop_proof_jtis" (
    "id" TEXT NOT NULL,
    "jkt" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dpop_proof_jtis_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dpop_proof_jtis_jkt_jti_key" ON "dpop_proof_jtis"("jkt", "jti");
CREATE INDEX "dpop_proof_jtis_expires_at_idx" ON "dpop_proof_jtis"("expires_at");
