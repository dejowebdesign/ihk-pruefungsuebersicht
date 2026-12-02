-- Archive flag for oral pool questions.
--
-- Additive and data-preserving: every existing question starts active, so no
-- exam, snapshot, rating or result changes. Questions referenced by an exam or
-- the replacement audit trail are never physically deleted; they are archived
-- instead. New exams draw only active questions.
ALTER TABLE "OralQuestion" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX "OralQuestion_active_idx" ON "OralQuestion"("active");
