-- Structured exam-focus data for every IHK location.
--
-- Purely additive: existing IHK rows, semantics, questions and exam snapshots
-- are untouched. A location without source data simply has an empty focus row
-- (or none in pre-migration data); the read API treats that as "Nicht hinterlegt".
CREATE TABLE "IhkExamFocus" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ihkLocationId" TEXT NOT NULL,
    "mainFocusRaw" TEXT,
    "mainFocusItemsJson" TEXT,
    "sourceSheetName" TEXT,
    "sourceRowNumber" INTEGER,
    "parseWarnings" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IhkExamFocus_ihkLocationId_fkey" FOREIGN KEY ("ihkLocationId") REFERENCES "IhkLocation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "IhkExamFocus_ihkLocationId_key" ON "IhkExamFocus"("ihkLocationId");
CREATE INDEX "IhkExamFocus_ihkLocationId_idx" ON "IhkExamFocus"("ihkLocationId");

CREATE TABLE "IhkExamTopic" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "examFocusId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "riskLevel" INTEGER,
    "riskRaw" TEXT,
    "reason" TEXT,
    "sortOrder" INTEGER NOT NULL,
    "sourceRowNumber" INTEGER,
    CONSTRAINT "IhkExamTopic_examFocusId_fkey" FOREIGN KEY ("examFocusId") REFERENCES "IhkExamFocus" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "IhkExamTopic_examFocusId_sortOrder_key" ON "IhkExamTopic"("examFocusId", "sortOrder");
CREATE INDEX "IhkExamTopic_examFocusId_idx" ON "IhkExamTopic"("examFocusId");

CREATE TABLE "IhkExamWeight" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "examFocusId" TEXT NOT NULL,
    "area" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "weightRaw" TEXT,
    "weightLevel" INTEGER,
    "trend" TEXT,
    "sortOrder" INTEGER NOT NULL,
    "sourceRowNumber" INTEGER,
    CONSTRAINT "IhkExamWeight_examFocusId_fkey" FOREIGN KEY ("examFocusId") REFERENCES "IhkExamFocus" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "IhkExamWeight_examFocusId_sortOrder_key" ON "IhkExamWeight"("examFocusId", "sortOrder");
CREATE INDEX "IhkExamWeight_examFocusId_idx" ON "IhkExamWeight"("examFocusId");
