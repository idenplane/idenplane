-- Theme assets uploaded through the Admin API are stored in the database,
-- so every instance serves the same files. Files already uploaded to an
-- instance's disk (uploads/themes/{realmId}/) are copied in by that
-- instance when it starts (ThemeUploadService), once.

-- CreateTable
CREATE TABLE "theme_assets" (
    "id" TEXT NOT NULL,
    "realm_id" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "theme_assets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "theme_assets_realm_id_filename_key" ON "theme_assets"("realm_id", "filename");

-- AddForeignKey
ALTER TABLE "theme_assets" ADD CONSTRAINT "theme_assets_realm_id_fkey" FOREIGN KEY ("realm_id") REFERENCES "realms"("id") ON DELETE CASCADE ON UPDATE CASCADE;
