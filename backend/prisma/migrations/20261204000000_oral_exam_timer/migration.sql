-- Additive timer metadata for the 15-minute oral-exam countdown.
-- Existing rows keep NULL and are handled by the read-time fallback; no
-- historical exam, rating or question snapshot is rewritten.
ALTER TABLE "OralExam" ADD COLUMN "startedAt" DATETIME;
ALTER TABLE "OralExam" ADD COLUMN "expiresAt" DATETIME;
