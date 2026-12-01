-- A user's language, saved when they pick one on a page (or set by an
-- admin), and used for the pages and emails they get.
ALTER TABLE "users" ADD COLUMN "locale" VARCHAR(10);

-- An empty supported_locales now means "every bundled locale". The old
-- default, {en}, was never enforced; keep those realms offering every
-- language instead of turning them English-only.
ALTER TABLE "realms" ALTER COLUMN "supported_locales" SET DEFAULT ARRAY[]::TEXT[];
UPDATE "realms" SET "supported_locales" = ARRAY[]::TEXT[] WHERE "supported_locales" = ARRAY['en']::TEXT[];
