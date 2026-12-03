-- Soft-delete marker for user accounts.
--
-- Additive and data-preserving: existing users keep every field and start with
-- deletedAt = NULL. Deleted accounts are removed from normal user queries and
-- cannot authenticate, but their row (and every exam/history reference) stays.
ALTER TABLE "User" ADD COLUMN "deletedAt" DATETIME;

CREATE INDEX "User_deletedAt_idx" ON "User"("deletedAt");
