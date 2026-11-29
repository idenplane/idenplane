-- Typing errors per behavioural sample (from the SDK's hasErrors), and each
-- user's usual error rate. Both nullable: rows and profiles from before this
-- migration have no error data, and are not compared on it.
ALTER TABLE "behavioral_samples" ADD COLUMN "error_count" INTEGER;
ALTER TABLE "behavioral_biometric_profiles" ADD COLUMN "avg_error_rate" DOUBLE PRECISION;
