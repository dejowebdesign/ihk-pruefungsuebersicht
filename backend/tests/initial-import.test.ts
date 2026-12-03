import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { runInitialImport } from "../src/importer/initial-import";
import type { ImportResult } from "../src/importer/initial-import";
import { caseExampleFingerprint } from "../src/lib/case-example-fingerprint";
import { buildExamFocusReport } from "../src/lib/exam-focus-report";
import { persistExamFocus } from "../src/importer/exam-focus-persist";
import { loadAllSheets } from "../src/lib/snapshot-loader";
import { setPrismaClient, disconnectPrisma } from "../src/db/prisma";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

let dbPath: string;
let shared: ImportResult;
let client: PrismaClient;

beforeAll(async () => {
  // Isolated SQLite file for this test run.
  dbPath = path.join(os.tmpdir(), `ihk-test-${Date.now()}.db`);
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  process.env.DATABASE_URL = `file:${dbPath}`;
  client = new PrismaClient();
  setPrismaClient(client);
  // Push schema into the empty SQLite db.
  const { execSync } = await import("node:child_process");
  execSync("npx prisma db push --skip-generate --force-reset --accept-data-loss", {
    cwd: path.resolve(__dirname, ".."),
    stdio: "ignore",
    env: { ...process.env },
  });
  // Re-bind client after db push reset.
  await client.$disconnect();
  client = new PrismaClient();
  setPrismaClient(client);

  // Run the import ONCE; all tests assert against this shared result.
  shared = await runInitialImport();
}, 180_000);

afterAll(async () => {
  await disconnectPrisma();
  if (dbPath && fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
});

describe("initial import (snapshot -> SQLite)", () => {
  it("imports all 85 sheets successfully", () => {
    expect(shared.status).toBe("SUCCESS");
    expect(shared.sheetsDetected).toBe(85);
    expect(shared.sheetsImported).toBe(85);
    expect(shared.sheetFailures).toBe(0);
  });

  it("creates 82 IHK locations from Übersicht", () => {
    expect(shared.ihkLocations).toBe(82);
  });

  it("imports 244 questions (regression)", () => {
    expect(shared.questions).toBe(244);
  });

  it("imports 12 unique case examples (18 exact duplicates skipped)", () => {
    expect(shared.caseExamples).toBe(12);
    expect(shared.warnings).toContain(
      "Skipped 18 duplicate case example(s) in Master_TOP_Fallbeispiele.",
    );
  });

  it("stores every unique case example exactly once", async () => {
    const rows = await client.caseExample.findMany({
      where: { importRunId: shared.importRunId! },
    });
    expect(rows).toHaveLength(12);
    expect(new Set(rows.map(caseExampleFingerprint)).size).toBe(rows.length);
  });

  it("keeps all three different 13-Jähriger solutions", async () => {
    const rows = await client.caseExample.findMany({
      where: {
        importRunId: shared.importRunId!,
        scenario: "13-Jähriger begeht Diebstahl",
      },
      orderBy: { sourceRowNumber: "asc" },
    });
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map(caseExampleFingerprint)).size).toBe(3);
    expect(new Set(rows.map((r) => r.perfectAnswer)).size).toBe(2);
    expect(new Set(rows.map((r) => r.legalBasis)).size).toBe(2);
  });

  it("preserves raw rows for every sheet", () => {
    expect(shared.rawRows).toBeGreaterThan(3250); // ~3259 total data rows
  });

  it("creates an ImportRun with SUCCESS status", async () => {
    expect(shared.importRunId).toBeTruthy();
    const run = await client.importRun.findUnique({ where: { id: shared.importRunId! } });
    expect(run?.status).toBe("SUCCESS");
    expect(run?.sheetsImported).toBe(85);
    expect(run?.caseExamples).toBe(12);
    expect(run?.dataRecords).toBe(1220);
  });

  it("persists 85 Sheet rows with raw JSON preserved", async () => {
    const count = await client.sheet.count();
    expect(count).toBe(85);
    const aachen = await client.sheet.findFirst({ where: { originalName: "Aachen" } });
    expect(aachen).toBeTruthy();
    expect(aachen!.headers).toBeTruthy();
    expect(aachen!.rawRowsJson).toBeTruthy();
    expect(JSON.parse(aachen!.rawRowsJson)).toBeInstanceOf(Array);
  });

  it("persists IhkRawRow for every data row", async () => {
    const total = await client.ihkRawRow.count();
    expect(total).toBe(3259);
  });

  it("links IhkSemantics to the right IHK location", async () => {
    const aachenLoc = await client.ihkLocation.findFirst({
      where: { importRunId: shared.importRunId!, ihkShortName: "Aachen" },
    });
    expect(aachenLoc).toBeTruthy();
    const sem = await client.ihkSemantics.findMany({
      where: { ihkLocationId: aachenLoc!.id },
    });
    expect(sem.length).toBeGreaterThan(0);
    const fields = sem.map((s) => s.field);
    expect(fields).toContain("Medium");
  });

describe("structured exam focus (Hauptschwerpunkte, Risiko, Gewichtung)", () => {
  it("reports the real import counts", () => {
    expect(shared.examFocusLocations).toBe(82);
    expect(shared.examFocusTopics).toBe(558);
    expect(shared.examFocusWeights).toBe(352);
    expect(shared.examFocusWarnings).toBeGreaterThan(0);
  });

  it("imports the Aachen focus values verbatim and keeps risk and weight separate", async () => {
    const location = await client.ihkLocation.findFirst({
      where: { importRunId: shared.importRunId!, ihkShortName: "Aachen" },
      include: { examFocus: { include: { topics: true, weights: true } } },
    });
    expect(location?.examFocus).toBeTruthy();
    const focus = location!.examFocus!;
    expect(focus.mainFocusRaw).toBe("RdöSuO, BGB, StGB/StPO");
    expect(JSON.parse(focus.mainFocusItemsJson!)).toEqual(["RdöSuO", "BGB", "StGB/StPO"]);
    expect(focus.sourceSheetName).toBe("Aachen");
    expect(focus.topics).toHaveLength(9);
    const rdosuo = focus.topics.find((t) => t.name === "RdöSuO");
    expect(rdosuo).toMatchObject({
      riskLevel: 3,
      riskRaw: "🟠 3",
      reason: "Öffentlich/privat + Gewaltenteilung",
    });
    // Risk 3 and weight 4 are independent source values.
    expect(focus.weights[0]).toMatchObject({
      area: "Strafrecht",
      weightLevel: 4,
      weightRaw: "🔴🔴🔴🔴",
      trend: "Starker Fokus auf saubere Definitionen.",
    });
  });

  it("covers all eight existing IHK themes and every risk stage in the real data", async () => {
    const topics = await client.ihkExamTopic.findMany({
      where: { examFocus: { ihkLocation: { importRunId: shared.importRunId! } } },
    });
    const names = new Set(topics.map((t) => t.name));
    for (const expected of [
      "RdöSuO",
      "GewO / BewachV",
      "Datenschutz",
      "BGB",
      "Straf- & Verfahrensrecht",
      "DGUV",
      "UmM",
      "UmW",
      "Sicherheitstechnik",
    ]) {
      expect(names.has(expected)).toBe(true);
    }
    const levels = new Set(topics.map((t) => t.riskLevel).filter((x) => x !== null));
    // The current real source uses stages 2..5; stage 1 is covered by the
    // parser test and the UI still supports all five.
    expect([...levels].sort()).toEqual([2, 3, 4, 5]);
  });

  it("maps aliases without attaching data to the wrong IHK", async () => {
    const rows = await client.ihkLocation.findMany({
      where: {
        importRunId: shared.importRunId!,
        ihkShortName: { in: ["Lahn-Dill", "Wetzlar", "Pfalz(Ludwigshafen)", "VSW Mainz"] },
      },
      include: { examFocus: { include: { topics: true } } },
    });
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.examFocus).toBeTruthy();
      expect(row.examFocus!.topics.length).toBeGreaterThan(0);
    }
    expect(rows.find((r) => r.ihkShortName === "Wetzlar")!.examFocus!.sourceSheetName).toBe(
      "Lahn-Dill",
    );
  });

  it("records missing tables as warnings, not as imported values", async () => {
    const aschaffenburg = await client.ihkLocation.findFirst({
      where: { importRunId: shared.importRunId!, ihkShortName: "Aschaffenburg" },
      include: { examFocus: { include: { topics: true, weights: true } } },
    });
    expect(aschaffenburg?.examFocus).toBeTruthy();
    expect(aschaffenburg!.examFocus!.mainFocusRaw).toBeNull();
    expect(aschaffenburg!.examFocus!.topics).toHaveLength(0);
    expect(aschaffenburg!.examFocus!.weights).toHaveLength(0);
    const warnings = JSON.parse(aschaffenburg!.examFocus!.parseWarnings!);
    expect(warnings).toContain("Keine Themengebiet-Tabelle gefunden.");
    expect(warnings).toContain("Keine Gewichtungstabelle gefunden.");
  });

  it("does not create duplicate focus rows or duplicate row orders", async () => {
    const rows = await client.ihkExamFocus.findMany({
      include: { topics: true, weights: true },
    });
    expect(rows).toHaveLength(82);
    expect(new Set(rows.map((r) => r.ihkLocationId)).size).toBe(82);
    for (const row of rows) {
      expect(new Set(row.topics.map((t) => t.sortOrder)).size).toBe(row.topics.length);
      expect(new Set(row.weights.map((w) => w.sortOrder)).size).toBe(row.weights.length);
    }
  });

  it("builds a verifiable report that separates missing values from imported data", async () => {
    const report = await buildExamFocusReport(client, shared.importRunId!);
    expect(report.totalLocations).toBe(82);
    expect(report.processedLocations).toBe(82);
    expect(report.topicCount).toBe(558);
    expect(report.weightCount).toBe(352);
    expect(report.withMainFocus).toBe(24);
    expect(report.missing.find((m) => m.ihkShortName === "Aschaffenburg")?.missing).toEqual(
      expect.arrayContaining(["Hauptschwerpunkte", "Themengebiete", "Gewichtung"]),
    );
    expect(report.unparseable).toEqual([]);
    expect(report.emptyTables.map((e) => e.ihkShortName).sort()).toEqual(["Heidenheim", "Siegen"]);
  });

  it("re-persisting the focus blocks is idempotent (no duplicate rows)", async () => {
    const sheets = await loadAllSheets();
    await persistExamFocus(client, shared.importRunId!, sheets);
    await persistExamFocus(client, shared.importRunId!, sheets);
    expect(await client.ihkExamFocus.count()).toBe(82);
    expect(await client.ihkExamTopic.count()).toBe(558);
    expect(await client.ihkExamWeight.count()).toBe(352);
  });
});
});
