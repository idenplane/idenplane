-- Time a behavioural sample's burst took, in ms. Typing speed is computed
-- from it; rows recorded before this column stay NULL and are not counted.
ALTER TABLE "behavioral_samples" ADD COLUMN "duration_ms" INTEGER;
