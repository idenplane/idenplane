ALTER TABLE "clients" ADD COLUMN "require_api_scope" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "client_api_scopes" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "client_scope_id" TEXT NOT NULL,
    CONSTRAINT "client_api_scopes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "client_api_scopes_client_id_client_scope_id_key" ON "client_api_scopes"("client_id", "client_scope_id");
CREATE INDEX "client_api_scopes_client_scope_id_idx" ON "client_api_scopes"("client_scope_id");
ALTER TABLE "client_api_scopes" ADD CONSTRAINT "client_api_scopes_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "client_api_scopes" ADD CONSTRAINT "client_api_scopes_client_scope_id_fkey" FOREIGN KEY ("client_scope_id") REFERENCES "client_scopes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
