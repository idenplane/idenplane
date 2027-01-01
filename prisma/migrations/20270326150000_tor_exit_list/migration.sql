CREATE TABLE "tor_exit_list" (
    "id" INTEGER NOT NULL DEFAULT 1 CHECK ("id" = 1),
    "source" TEXT NOT NULL,
    "addresses" TEXT[] NOT NULL,
    "published_at" TIMESTAMP(3) NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "tor_exit_list_pkey" PRIMARY KEY ("id")
);
