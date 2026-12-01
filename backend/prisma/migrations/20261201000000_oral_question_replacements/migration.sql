-- Audit trail for randomly replaced oral-exam questions.
--
-- Additive only: one new table, no changes to existing rows. The live
-- OralExamQuestion row always points at the question currently being asked;
-- each row here preserves the question (and its rating/answer state) that was
-- replaced, so the original wording stays traceable. Deleting an exam cascades
-- through its items to these rows; pool questions are never touched.

CREATE TABLE "OralExamQuestionReplacement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "examItemId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "excelId" TEXT NOT NULL,
    "questionText" TEXT NOT NULL,
    "answerText" TEXT,
    "rating" TEXT,
    "points" REAL NOT NULL DEFAULT 0,
    "note" TEXT,
    "candidateAnswer" TEXT,
    "replacedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OralExamQuestionReplacement_examItemId_fkey" FOREIGN KEY ("examItemId") REFERENCES "OralExamQuestion" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "OralExamQuestionReplacement_examItemId_idx" ON "OralExamQuestionReplacement"("examItemId");
