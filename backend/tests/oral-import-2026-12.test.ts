// Verbatim-import gate for the questions extracted from
// `Extrahierte_Pruefungsfragen.xlsx` (December 2026).
//
// The workbook itself is not committed (it is a user-supplied binary). The
// committed classification JSON is the machine-readable audit trail: it has
// one record for every one of the 498 source rows, including the source answer
// and the duplicate decision. These tests make the seed file answerable to that
// audit trail and pin the append-only baseline of the pre-existing 431 rows.

import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import seedRaw from "../prisma/seed/oral-questions.json";
import classificationRaw from "../prisma/seed/oral-import-2026-12-classification.json";

type SeedRow = {
  excelId: string;
  thema: string;
  nr: number | null;
  quelle: string | null;
  frage: string;
  erw: string | null;
  geprueft: string | null;
};

type ClassificationRow = {
  sheet: string;
  sourceRow: number;
  sourceNr: string | null;
  sourceTheme: string;
  sourceFach: string;
  question: string;
  answer: string;
  category: "NEW" | "DUPLICATE_EXACT" | "DUPLICATE_EXACT_WITHIN_EXCEL" | "DUPLICATE_CONTENT";
  matched: string;
  reason: string;
  importedExcelId: string;
  assignedTheme: string;
};

const rows = seedRaw as SeedRow[];
const classification = classificationRaw as ClassificationRow[];
const ORIGINAL_COUNT = 431;
const IMPORTED_COUNT = 173;
// Phase 19 re-assigned the Gewerberecht/RdOesO rows to two themes, so the
// baseline pins every OTHER field (id, nr, source, question, answer, checked).
const BASELINE_HASH = "5f7c65ab78b5eb3e2be077d4717323e288e743ca6eef0b8aef7abfe9a48f9856";
const SOURCE_FILE = "Extrahierte_Pruefungsfragen.xlsx";

const normalize = (value: string) =>
  value
    .normalize("NFC")
    .toLocaleLowerCase("de")
    .replace(/[^0-9a-zäöüß]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const imported = rows.slice(ORIGINAL_COUNT);
const original = rows.slice(0, ORIGINAL_COUNT);
const newRows = classification.filter((r) => r.category === "NEW");
const byId = new Map(rows.map((r) => [r.excelId, r]));

const EXPECTED_THEME_COUNTS: Record<string, number> = {
  "Buergerliches Gesetzbuch / Jedermannsrechte": 9,
  "Straf- und Verfahrensrecht": 16,
  "Umgang mit Menschen / Deeskalation": 27,
  Gewerberecht: 12,
  "Recht der oeffentlichen Sicherheit und Ordnung": 11,
  Datenschutzrecht: 11,
  Unfallverhuetungsvorschriften: 31,
  "Umgang mit Waffen": 14,
  "Grundlagen der Sicherheitstechnik": 42,
};

describe("Excel import 2026-12 — classification coverage", () => {
  it("classifies every source row exactly once", () => {
    expect(classification).toHaveLength(498);
    const keys = classification.map((r) => `${r.sheet}#${r.sourceRow}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(classification.filter((r) => r.sheet === "Alle Fragen")).toHaveLength(298);
    expect(classification.filter((r) => r.sheet === "DBA Fragen")).toHaveLength(200);
  });

  it("has no unclassified or invalid rows", () => {
    expect(classification.every((r) => r.question.trim() && r.answer.trim())).toBe(true);
    expect(classification.every((r) => r.assignedTheme)).toBe(true);
    expect(classification.filter((r) => r.category === "NEW")).toHaveLength(IMPORTED_COUNT);
  });

  it("documents the duplicate decisions with a target", () => {
    for (const r of classification) {
      if (r.category !== "NEW") expect(r.matched, `${r.sheet}#${r.sourceRow}`).not.toBe("");
      if (r.category === "NEW") expect(r.matched).toBe("");
    }
  });

  it("uses the expected decision categories", () => {
    const counts = classification.reduce<Record<string, number>>((acc, r) => {
      acc[r.category] = (acc[r.category] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({
      NEW: 173,
      DUPLICATE_CONTENT: 203,
      DUPLICATE_EXACT_WITHIN_EXCEL: 105,
      DUPLICATE_EXACT: 17,
    });
  });
});

describe("Excel import 2026-12 — append-only seed integrity", () => {
  it("keeps the pre-existing 431 rows' text byte-for-byte unchanged", () => {
    expect(rows).toHaveLength(ORIGINAL_COUNT + IMPORTED_COUNT);
    const stripped = original.map(({ thema: _thema, ...rest }) => rest);
    const hash = createHash("sha256").update(JSON.stringify(stripped)).digest("hex");
    expect(hash).toBe(BASELINE_HASH);
  });

  it("imports exactly the NEW records and nothing else", () => {
    expect(imported).toHaveLength(IMPORTED_COUNT);
    expect(imported.map((r) => r.excelId)).toEqual(newRows.map((r) => r.importedExcelId));
  });

  it("keeps every imported question verbatim and mapped to its assigned theme", () => {
    for (const source of newRows) {
      const row = byId.get(source.importedExcelId);
      expect(row, source.importedExcelId).toBeTruthy();
      expect(row!.frage).toBe(source.question.trim());
      expect(row!.erw).toBe(source.answer.trim());
      expect(row!.thema).toBe(source.assignedTheme);
      expect(row!.quelle).toBe(SOURCE_FILE);
      expect(row!.nr).toBeNull();
      expect(row!.geprueft).toBeNull();
    }
  });

  it("has unique excelIds and unique questions within the import", () => {
    const ids = imported.map((r) => r.excelId);
    expect(new Set(ids).size).toBe(ids.length);
    const questions = imported.map((r) => normalize(r.frage));
    expect(new Set(questions).size).toBe(questions.length);
  });

  it("does not re-import an exact existing question", () => {
    const existing = new Set(original.map((r) => normalize(r.frage)));
    const collisions = imported.filter((r) => existing.has(normalize(r.frage))).map((r) => r.excelId);
    expect(collisions).toEqual([]);
  });

  it("uses the expected per-theme distribution", () => {
    const counts = imported.reduce<Record<string, number>>((acc, r) => {
      acc[r.thema] = (acc[r.thema] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual(EXPECTED_THEME_COUNTS);
  });

  it("keeps the existing theme names and the 9-theme model", () => {
    const themes = new Set(rows.map((r) => r.thema));
    expect(themes.size).toBe(9);
    expect([...themes].sort()).toEqual(Object.keys(EXPECTED_THEME_COUNTS).sort());
  });
});
