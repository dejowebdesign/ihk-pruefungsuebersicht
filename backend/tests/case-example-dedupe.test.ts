import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { loadSheet } from "../src/lib/snapshot-loader";
import { normalizeCaseExamples } from "../src/lib/normalize";
import {
  caseExampleFingerprint,
  normalizeCaseText,
  type CaseExampleContent,
} from "../src/lib/case-example-fingerprint";
import {
  dedupeCaseExamples,
  planCaseExampleDedupe,
  type CaseExampleRow,
} from "../src/importer/case-example-dedupe";
import { makeIsolatedDb } from "./helpers/db";

let client: PrismaClient;
let cleanup: () => Promise<void>;
let dbPath: string;
let backupDir: string;

beforeAll(async () => {
  ({ client, cleanup, dbPath } = await makeIsolatedDb());
  backupDir = fs.mkdtempSync(path.join(os.tmpdir(), "ihk-case-dedupe-"));
}, 180_000);

afterAll(async () => {
  await cleanup();
  fs.rmSync(backupDir, { recursive: true, force: true });
});

function content(overrides: Partial<CaseExampleContent> = {}): CaseExampleContent {
  return {
    category: "Strafrecht",
    scenario: "Diebstahl im Geschäft",
    perfectAnswer: "Prüfung §242 StGB.",
    legalBasis: "§242 StGB",
    difficulty: "4",
    cluster: "Einzelhandel",
    followUp1: "Darf ich festhalten?",
    answer1: "Ja, §127 StPO.",
    followUp2: null,
    answer2: null,
    ...overrides,
  };
}

async function seedLegacyRun(): Promise<string> {
  const run = await client.importRun.create({
    data: {
      status: "SUCCESS",
      source: "snapshot",
      sourceRef: "legacy-duplicates",
      caseExamples: 30,
      dataRecords: 1238,
    },
  });
  const sheet = await client.sheet.create({
    data: {
      importRunId: run.id,
      gid: "legacy",
      originalName: "Master_TOP_Fallbeispiele",
      sheetType: "MASTER_CASES",
      orderIndex: 0,
      rowCount: 30,
      colCount: 11,
      headers: "[]",
      rawRowsJson: "[]",
    },
  });
  const rows = normalizeCaseExamples(await loadSheet("Master_TOP_Fallbeispiele"));
  await client.caseExample.createMany({
    data: rows.map((row) => ({
      importRunId: run.id,
      sourceSheetId: sheet.id,
      ...row,
    })),
  });
  return run.id;
}

describe("case example content fingerprint", () => {
  it("ignores formatting-only differences but keeps content differences", () => {
    expect(normalizeCaseText("  Ein\tSatz\r\nmit   Abstand  ")).toBe("Ein Satz mit Abstand");
    expect(normalizeCaseText("Mu\u0308ller")).toBe(normalizeCaseText("Müller"));

    const base = content();
    expect(caseExampleFingerprint(base)).toBe(
      caseExampleFingerprint(content({ scenario: "  Diebstahl   im Geschäft\n" })),
    );
    expect(caseExampleFingerprint(base)).not.toBe(
      caseExampleFingerprint(content({ perfectAnswer: "Andere Lösung." })),
    );
    expect(caseExampleFingerprint(base)).not.toBe(
      caseExampleFingerprint(content({ legalBasis: "§127 StPO" })),
    );
  });

  it("finds 18 duplicates in the source snapshot and keeps 12 unique cases", async () => {
    const rows = normalizeCaseExamples(await loadSheet("Master_TOP_Fallbeispiele"));
    expect(rows).toHaveLength(30);

    const withIds: CaseExampleRow[] = rows.map((row, index) => ({
      ...row,
      id: String(index + 1),
      importRunId: "snapshot-run",
    }));
    const plan = planCaseExampleDedupe(withIds);

    expect(plan.before).toBe(30);
    expect(plan.duplicateCount).toBe(18);
    expect(plan.after).toBe(12);
    expect(plan.groups).toHaveLength(9);
    expect(plan.groups.every((group) => group.duplicates.length === 2)).toBe(true);
  });

  it("keeps the three different 13-Jähriger solutions apart", async () => {
    const rows = normalizeCaseExamples(await loadSheet("Master_TOP_Fallbeispiele"));
    const teen = rows.filter((row) => row.scenario === "13-Jähriger begeht Diebstahl");
    expect(teen).toHaveLength(3);
    expect(new Set(teen.map(caseExampleFingerprint)).size).toBe(3);
  });
});

describe("cleanup of existing case examples", () => {
  it("dry-runs, backs up and removes only exact duplicates", async () => {
    const runId = await seedLegacyRun();
    const count = (id: string) => client.caseExample.count({ where: { importRunId: id } });

    expect(await count(runId)).toBe(30);

    const dry = await dedupeCaseExamples(client, { importRunId: runId });
    expect(dry.duplicateCount).toBe(18);
    expect(dry.deletedCount).toBe(0);
    expect(await count(runId)).toBe(30);

    // Link a change record to a row that will be deleted; the cascade must
    // remove it together with the duplicate.
    const duplicate = await client.caseExample.findFirst({
      where: { importRunId: runId, sourceRowNumber: 11 },
    });
    expect(duplicate).toBeTruthy();
    await client.changeRecord.create({
      data: {
        importRunId: runId,
        entityType: "CaseExample",
        entityId: duplicate!.id,
        caseExampleId: duplicate!.id,
        field: "scenario",
        oldValue: "old",
        newValue: "new",
      },
    });

    const backupPath = path.join(backupDir, "cleanup.json");
    const applied = await dedupeCaseExamples(client, {
      importRunId: runId,
      apply: true,
      backupPath,
    });

    expect(applied.deletedCount).toBe(18);
    expect(applied.after).toBe(12);
    expect(await count(runId)).toBe(12);
    expect(await client.changeRecord.count({ where: { caseExampleId: duplicate!.id } })).toBe(0);

    const runAfter = await client.importRun.findUnique({ where: { id: runId } });
    expect(runAfter?.caseExamples).toBe(12);
    expect(runAfter?.dataRecords).toBe(1220);

    const remaining = await client.caseExample.findMany({ where: { importRunId: runId } });
    expect(new Set(remaining.map(caseExampleFingerprint)).size).toBe(12);

    const teen = await client.caseExample.findMany({
      where: { importRunId: runId, scenario: "13-Jähriger begeht Diebstahl" },
    });
    expect(teen).toHaveLength(3);

    const backup = JSON.parse(fs.readFileSync(backupPath, "utf8"));
    expect(backup.before).toBe(30);
    expect(backup.after).toBe(12);
    expect(backup.duplicateCount).toBe(18);
    expect(backup.deleted).toHaveLength(18);
    expect(backup.kept).toHaveLength(9);
    expect(backup.allRows).toHaveLength(30);

    // Idempotent: a second run finds nothing to delete and writes no backup.
    const secondBackup = path.join(backupDir, "cleanup-second.json");
    const again = await dedupeCaseExamples(client, {
      importRunId: runId,
      apply: true,
      backupPath: secondBackup,
    });
    expect(again.duplicateCount).toBe(0);
    expect(again.deletedCount).toBe(0);
    expect(fs.existsSync(secondBackup)).toBe(false);
    expect(await count(runId)).toBe(12);
  }, 60_000);

  it("writes the default backup next to the database", async () => {
    const runId = await seedLegacyRun();
    const result = await dedupeCaseExamples(client, { importRunId: runId, apply: true });

    expect(result.deletedCount).toBe(18);
    expect(result.backupPath).toBeTruthy();
    expect(path.dirname(result.backupPath!)).toBe(
      path.join(path.dirname(dbPath), "backups"),
    );
    expect(fs.existsSync(result.backupPath!)).toBe(true);
    expect(await client.caseExample.count({ where: { importRunId: runId } })).toBe(12);

    fs.rmSync(result.backupPath!, { force: true });
  }, 60_000);

  it("only cleans the selected import run", async () => {
    const runA = await seedLegacyRun();
    const runB = await seedLegacyRun();

    const result = await dedupeCaseExamples(client, {
      importRunId: runA,
      apply: true,
      backupPath: path.join(backupDir, "run-a.json"),
    });
    expect(result.deletedCount).toBe(18);
    expect(await client.caseExample.count({ where: { importRunId: runA } })).toBe(12);
    expect(await client.caseExample.count({ where: { importRunId: runB } })).toBe(30);
    const runAAfter = await client.importRun.findUnique({ where: { id: runA } });
    const runBAfter = await client.importRun.findUnique({ where: { id: runB } });
    expect(runAAfter?.caseExamples).toBe(12);
    expect(runAAfter?.dataRecords).toBe(1220);
    expect(runBAfter?.caseExamples).toBe(30);
    expect(runBAfter?.dataRecords).toBe(1238);
  }, 60_000);
});
