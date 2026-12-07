// Production repair: migrate an old Phase-10 database (9 themes, 377 questions)
// to the current 9-theme/604-question model without losing history. The old
// Gewerberecht and RdOesO themes stay separate; the Phase 11 merge is undone.
//
// The test builds the old shape explicitly instead of relying on an old seed
// file: 9 old themes with orderKeys 1..9, 377 questions from the current seed
// (split back into the old Gewerberecht/RdOesO themes), a manual question, an
// archived seed question, and three historical exams (legacy points, current
// percent, already-version-1).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { setPrismaClient, disconnectPrisma } from "../src/db/prisma";
import { ensureOralPoolSeeded, seedOralPool } from "../src/oral/seed";
import { migrateOralThemes } from "../src/oral/migrate-themes";
import {
  ORAL_THEMES,
  ORAL_MERGED_THEME_NAME,
  ORAL_GEWERBE_THEME_NAME,
  ORAL_RDOESO_THEME_NAME,
} from "../src/oral/themes";
import { createApp } from "../src/api/app";
import { makeRequester } from "./helpers/request";
import seedRaw from "../prisma/seed/oral-questions.json";

const TEST_TOKEN = "oral-theme-migration-token-do-not-use-in-prod";
const SEED_COUNT = 604;

type SeedRow = {
  excelId: string;
  thema: string;
  nr?: number | null;
  quelle?: string | null;
  frage: string;
  erw?: string | null;
  geprueft?: string | null;
};

const OLD_THEMES = [
  { orderKey: 1, name: "Recht der oeffentlichen Sicherheit und Ordnung", weight: 8 },
  { orderKey: 2, name: "Gewerberecht / Bewachungsverordnung", weight: 12 },
  { orderKey: 3, name: "Buergerliches Gesetzbuch / Jedermannsrechte", weight: 12 },
  { orderKey: 4, name: "Straf- und Verfahrensrecht", weight: 12 },
  { orderKey: 5, name: "Umgang mit Waffen", weight: 8 },
  { orderKey: 6, name: "Umgang mit Menschen / Deeskalation", weight: 16 },
  { orderKey: 7, name: "Datenschutzrecht", weight: 8 },
  { orderKey: 8, name: "Grundlagen der Sicherheitstechnik", weight: 16 },
  { orderKey: 9, name: "Unfallverhuetungsvorschriften", weight: 8 },
];

// Exact Phase-10 distribution: 377 questions.
const OLD_COUNTS: Record<string, number> = {
  "Recht der oeffentlichen Sicherheit und Ordnung": 33,
  "Gewerberecht / Bewachungsverordnung": 20,
  "Buergerliches Gesetzbuch / Jedermannsrechte": 44,
  "Straf- und Verfahrensrecht": 66,
  "Umgang mit Waffen": 58,
  "Umgang mit Menschen / Deeskalation": 50,
  Datenschutzrecht: 42,
  "Grundlagen der Sicherheitstechnik": 53,
  Unfallverhuetungsvorschriften: 11,
};

let dbPath: string;
let client: PrismaClient;

async function createOldDatabase(db: PrismaClient): Promise<{
  oldIds: Set<string>;
  manualId: string;
  archivedId: string;
  legacyExamId: string;
  percentExamId: string;
  versionOneExamId: string;
}> {
  const themes = new Map<string, string>();
  for (const theme of OLD_THEMES) {
    const row = await db.oralTheme.create({
      data: { ...theme, questionsPerExam: 1 },
    });
    themes.set(theme.name, row.id);
  }

  const rows = seedRaw as SeedRow[];
  const selected: Array<{ row: SeedRow; themeName: string }> = [];
  for (const theme of OLD_THEMES) {
    const wanted = OLD_COUNTS[theme.name];
    const candidates =
      theme.name === "Recht der oeffentlichen Sicherheit und Ordnung"
        ? rows.filter((r) => r.excelId.startsWith("RdOesO-"))
        : theme.name === "Gewerberecht / Bewachungsverordnung"
          ? rows.filter((r) => r.excelId.startsWith("Gewerberecht-"))
          : rows.filter((r) => r.thema === theme.name);
    if (candidates.length < wanted) {
      throw new Error(`test setup: ${theme.name} has only ${candidates.length} rows`);
    }
    for (const row of candidates.slice(0, wanted)) {
      selected.push({ row, themeName: theme.name });
    }
  }
  expect(selected).toHaveLength(377);

  const oldIds = new Set<string>();
  for (const { row, themeName } of selected) {
    const created = await db.oralQuestion.create({
      data: {
        excelId: row.excelId,
        themeId: themes.get(themeName)!,
        nr: row.nr ?? null,
        source: row.quelle ?? null,
        question: row.frage,
        answer: row.erw ?? null,
        checked: row.geprueft ?? null,
      },
    });
    oldIds.add(created.id);
  }

  const manual = await db.oralQuestion.create({
    data: {
      excelId: "MAN-MIGRATION-TEST",
      themeId: themes.get("Buergerliches Gesetzbuch / Jedermannsrechte")!,
      nr: 999,
      source: null,
      checked: null,
      question: "Manuelle Frage bleibt erhalten?",
      answer: "Ja, auch nach der Migration.",
    },
  });

  const archived = await db.oralQuestion.findUniqueOrThrow({
    where: { excelId: "BGB-01" },
  });
  await db.oralQuestion.update({
    where: { id: archived.id },
    data: { active: false },
  });

  const pool = await db.oralQuestion.findMany({
    where: { excelId: { in: ["BGB-01", "BGB-02", "StGB-01", "StGB-02", "UmW-01", "UmW-02"] } },
    orderBy: { excelId: "asc" },
  });
  const byId = new Map(pool.map((q) => [q.excelId, q]));

  const candidate = await db.oralCandidate.create({ data: { name: "Alt-Prüfling" } });
  const themeNameById = new Map([...themes].map(([name, id]) => [id, name]));
  const item = (excelId: string, orderKey: number, weight: number, rating: string) => {
    const q = byId.get(excelId)!;
    return {
      questionId: q.id,
      orderKey,
      themeName: themeNameById.get(q.themeId)!,
      weight,
      rating,
      points: 0,
      note: `Kommentar ${excelId}`,
      candidateAnswer: `Antwort ${excelId}`,
      questionText: q.question,
      answerText: q.answer,
    };
  };

  const legacyExam = await db.oralExam.create({
    data: {
      candidateId: candidate.id,
      status: "completed",
      completedAt: new Date("2026-01-01T00:00:00.000Z"),
      // Simulate a DB created with `db push`: the new column defaults to 2,
      // but the stored per-question point weights prove this is a legacy exam.
      scoringVersion: 2,
      maxPoints: 100,
      totalPoints: 20,
      percent: 20,
      result: "Nicht bestanden",
      items: {
        create: [item("BGB-02", 1, 8, "richtig"), item("StGB-01", 2, 12, "teilweise richtig")],
      },
    },
  });

  const percentExam = await db.oralExam.create({
    data: {
      candidateId: candidate.id,
      status: "completed",
      completedAt: new Date("2026-02-01T00:00:00.000Z"),
      scoringVersion: 2,
      maxPoints: 100,
      totalPoints: 0,
      percent: 13.5,
      result: "Nicht bestanden",
      items: {
        create: [item("UmW-01", 1, 18, "richtig"), item("UmW-02", 2, 9, "teilweise richtig")],
      },
    },
  });

  const versionOneExam = await db.oralExam.create({
    data: {
      candidateId: candidate.id,
      status: "draft",
      scoringVersion: 1,
      maxPoints: 100,
      totalPoints: 0,
      percent: 0,
      result: "Nicht bestanden",
      items: { create: [item("BGB-02", 1, 8, "falsch")] },
    },
  });

  return {
    oldIds,
    manualId: manual.id,
    archivedId: archived.id,
    legacyExamId: legacyExam.id,
    percentExamId: percentExam.id,
    versionOneExamId: versionOneExam.id,
  };
}

beforeAll(async () => {
  dbPath = path.join(os.tmpdir(), `ihk-oral-theme-migration-${Date.now()}.db`);
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  process.env.DATABASE_URL = `file:${dbPath}?connection_limit=1`;
  process.env.ADMIN_TOKEN = TEST_TOKEN;
  execSync("npx prisma db push --skip-generate --force-reset --accept-data-loss", {
    cwd: path.resolve(__dirname, ".."),
    stdio: "ignore",
    env: { ...process.env },
  });
  client = new PrismaClient();
  setPrismaClient(client);
}, 180_000);

afterAll(async () => {
  await disconnectPrisma();
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
});

describe("Phase-10 database repair", () => {
  it("migrates to 9 themes, keeps Gewerberecht/RdOesO separate, adds 227 questions, and preserves history", async () => {
    const setup = await createOldDatabase(client);
    const beforeLegacy = await client.oralExam.findUniqueOrThrow({
      where: { id: setup.legacyExamId },
      include: { items: { orderBy: { orderKey: "asc" } } },
    });
    const beforePercent = await client.oralExam.findUniqueOrThrow({
      where: { id: setup.percentExamId },
      include: { items: { orderBy: { orderKey: "asc" } } },
    });
    const beforeVersionOne = await client.oralExam.findUniqueOrThrow({
      where: { id: setup.versionOneExamId },
      include: { items: { orderBy: { orderKey: "asc" } } },
    });

    const result = await ensureOralPoolSeeded(client);
    expect(result.seeded).toBe(true);
    expect(result.repaired).toBe(true);
    expect(result.themes).toBe(9);
    expect(result.questions).toBe(SEED_COUNT);

    const themes = await client.oralTheme.findMany({ orderBy: { orderKey: "asc" } });
    expect(themes).toHaveLength(9);
    expect(themes.map((t) => t.name)).toEqual(ORAL_THEMES.map((t) => t.name));
    expect(themes.map((t) => t.orderKey)).toEqual(ORAL_THEMES.map((t) => t.orderKey));
    expect(themes.map((t) => t.weight)).toEqual(ORAL_THEMES.map((t) => t.weight));
    expect(themes.map((t) => t.questionsPerExam)).toEqual(
      ORAL_THEMES.map((t) => t.questionsPerExam),
    );

    const gewerbe = themes.find((t) => t.name === "Gewerberecht")!;
    const rdoesO = themes.find(
      (t) => t.name === "Recht der oeffentlichen Sicherheit und Ordnung",
    )!;
    const gewIds = await client.oralQuestion.findMany({
      where: { themeId: gewerbe.id },
      select: { excelId: true },
    });
    const rdIds = await client.oralQuestion.findMany({
      where: { themeId: rdoesO.id },
      select: { excelId: true },
    });
    expect(gewIds.length).toBe(38);
    expect(gewIds.every((q) => q.excelId.startsWith("Gewerberecht-"))).toBe(true);
    expect(rdIds.every((q) => !q.excelId.startsWith("Gewerberecht-"))).toBe(true);
    expect(rdIds.some((q) => q.excelId.startsWith("RdOesO-"))).toBe(true);

    // 604 seed rows + the manual row. The archived seed row is still a row.
    expect(await client.oralQuestion.count()).toBe(SEED_COUNT + 1);
    const manual = await client.oralQuestion.findUniqueOrThrow({
      where: { id: setup.manualId },
    });
    expect(manual.excelId).toBe("MAN-MIGRATION-TEST");
    expect(manual.question).toBe("Manuelle Frage bleibt erhalten?");
    expect(manual.source).toBeNull();
    expect(manual.checked).toBeNull();
    expect(manual.active).toBe(true);

    const archived = await client.oralQuestion.findUniqueOrThrow({
      where: { id: setup.archivedId },
    });
    expect(archived.active).toBe(false);
    expect(archived.excelId).toBe("BGB-01");

    // Every old row kept its id; every seed row exists exactly once.
    for (const oldId of setup.oldIds) {
      expect(await client.oralQuestion.findUnique({ where: { id: oldId } })).toBeTruthy();
    }
    const allIds = await client.oralQuestion.findMany({ select: { excelId: true } });
    expect(new Set(allIds.map((q) => q.excelId)).size).toBe(allIds.length);
    for (const seedRow of seedRaw as SeedRow[]) {
      expect(
        await client.oralQuestion.findUnique({ where: { excelId: seedRow.excelId } }),
        `missing ${seedRow.excelId}`,
      ).toBeTruthy();
    }
    const themeIds = new Set(themes.map((t) => t.id));
    const orphans = await client.oralQuestion.findMany({ select: { themeId: true } });
    expect(orphans.every((q) => themeIds.has(q.themeId))).toBe(true);

    // Historical classification: only the exam with legacy point weights moves
    // to 1; the current percent exam and the already-version-1 exam stay as-is.
    const legacyAfter = await client.oralExam.findUniqueOrThrow({
      where: { id: setup.legacyExamId },
      include: { items: { orderBy: { orderKey: "asc" } } },
    });
    expect(legacyAfter.scoringVersion).toBe(1);
    expect(legacyAfter.items).toEqual(beforeLegacy.items);
    expect(legacyAfter.percent).toBe(beforeLegacy.percent);
    expect(legacyAfter.result).toBe(beforeLegacy.result);

    const percentAfter = await client.oralExam.findUniqueOrThrow({
      where: { id: setup.percentExamId },
      include: { items: { orderBy: { orderKey: "asc" } } },
    });
    expect(percentAfter.scoringVersion).toBe(2);
    expect(percentAfter.items).toEqual(beforePercent.items);
    expect(percentAfter.percent).toBe(beforePercent.percent);

    const versionOneAfter = await client.oralExam.findUniqueOrThrow({
      where: { id: setup.versionOneExamId },
      include: { items: { orderBy: { orderKey: "asc" } } },
    });
    expect(versionOneAfter.scoringVersion).toBe(1);
    expect(versionOneAfter.items).toEqual(beforeVersionOne.items);

    // API total counts active questions: 603 active seed rows + 1 manual.
    const app = createApp();
    const req = makeRequester(app, TEST_TOKEN);
    const response = await req("/api/oral/pool?limit=1");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      pagination: { total: number };
    };
    expect(body.pagination.total).toBe(SEED_COUNT);
  }, 180_000);

  it("is idempotent on the repaired database", async () => {
    const before = {
      themes: await client.oralTheme.count(),
      questions: await client.oralQuestion.count(),
      exams: await client.oralExam.findMany({
        orderBy: { createdAt: "asc" },
        select: { id: true, scoringVersion: true, percent: true, result: true },
      }),
    };
    const result = await ensureOralPoolSeeded(client);
    expect(result.seeded).toBe(false);
    expect(result.repaired).toBe(false);
    expect(await client.oralTheme.count()).toBe(before.themes);
    expect(await client.oralQuestion.count()).toBe(before.questions);
    expect(
      await client.oralExam.findMany({
        orderBy: { createdAt: "asc" },
        select: { id: true, scoringVersion: true, percent: true, result: true },
      }),
    ).toEqual(before.exams);
  });
});

describe("Phase-11 merged database repair (8 themes -> 9 themes)", () => {
  it("splits Gewerberecht questions out of the merged theme row and keeps history", async () => {
    const p11Path = path.join(os.tmpdir(), `ihk-oral-phase11-${Date.now()}.db`);
    if (fs.existsSync(p11Path)) fs.unlinkSync(p11Path);
    const env = { ...process.env, DATABASE_URL: `file:${p11Path}` };
    execSync("npx prisma db push --skip-generate --force-reset --accept-data-loss", {
      cwd: path.resolve(__dirname, ".."),
      stdio: "ignore",
      env,
    });
    const db = new PrismaClient({ datasources: { db: { url: `file:${p11Path}` } } });
    try {
      // Phase 11 shape: 8 themes, Gewerberecht merged into RdOesO.
      const defs = [
        { orderKey: 1, name: "Buergerliches Gesetzbuch / Jedermannsrechte", weight: 18 },
        { orderKey: 2, name: "Straf- und Verfahrensrecht", weight: 18 },
        { orderKey: 3, name: "Umgang mit Menschen / Deeskalation", weight: 18 },
        { orderKey: 4, name: ORAL_MERGED_THEME_NAME, weight: 10 },
        { orderKey: 5, name: "Datenschutzrecht", weight: 9 },
        { orderKey: 6, name: "Unfallverhuetungsvorschriften", weight: 9 },
        { orderKey: 7, name: "Umgang mit Waffen", weight: 9 },
        { orderKey: 8, name: "Grundlagen der Sicherheitstechnik", weight: 9 },
      ];
      const themes = new Map<string, string>();
      for (const def of defs) {
        const row = await db.oralTheme.create({ data: { ...def, questionsPerExam: 2 } });
        themes.set(def.name, row.id);
      }
      const mergedId = themes.get(ORAL_MERGED_THEME_NAME)!;

      const q = async (excelId: string, themeId: string) =>
        db.oralQuestion.create({
          data: {
            excelId,
            themeId,
            question: `Frage ${excelId}?`,
            answer: `Antwort ${excelId}.`,
          },
        });
      const gewQuestions = await Promise.all([
        q("Gewerberecht-01", mergedId),
        q("Gewerberecht-02", mergedId),
        q("Gewerberecht-03", mergedId),
      ]);
      const rdQuestions = await Promise.all([
        q("RdOesO-01", mergedId),
        q("RdOesO-02", mergedId),
        q("RdOesO-03", mergedId),
      ]);
      const manual = await q("MAN-PHASE11-TEST", mergedId);
      await q("BGB-01", themes.get("Buergerliches Gesetzbuch / Jedermannsrechte")!);

      const candidate = await db.oralCandidate.create({ data: { name: "Phase11 Prüfling" } });
      const exam = await db.oralExam.create({
        data: {
          candidateId: candidate.id,
          status: "completed",
          completedAt: new Date("2026-03-01T00:00:00.000Z"),
          scoringVersion: 2,
          maxPoints: 100,
          percent: 10,
          result: "Nicht bestanden",
          items: {
            create: [
              {
                questionId: gewQuestions[0].id,
                orderKey: 1,
                themeName: ORAL_MERGED_THEME_NAME,
                weight: 10,
                rating: "richtig",
                points: 0,
                note: "Gewerbe",
                candidateAnswer: "Antwort",
                questionText: gewQuestions[0].question,
                answerText: gewQuestions[0].answer,
              },
              {
                questionId: rdQuestions[0].id,
                orderKey: 2,
                themeName: ORAL_MERGED_THEME_NAME,
                weight: 10,
                rating: "richtig",
                points: 0,
                note: "RdOesO",
                candidateAnswer: "Antwort",
                questionText: rdQuestions[0].question,
                answerText: rdQuestions[0].answer,
              },
            ],
          },
        },
        include: { items: { orderBy: { orderKey: "asc" } } },
      });
      const beforeItems = exam.items;
      const beforeQuestionCount = await db.oralQuestion.count();

      const result = await migrateOralThemes(db);
      expect(result.changed).toBe(true);
      expect(result.themes).toBe(9);

      const after = await db.oralTheme.findMany({ orderBy: { orderKey: "asc" } });
      expect(after).toHaveLength(9);
      expect(after.map((t) => t.name)).toEqual(ORAL_THEMES.map((t) => t.name));
      expect(after.map((t) => t.orderKey)).toEqual(ORAL_THEMES.map((t) => t.orderKey));
      expect(after.map((t) => t.weight)).toEqual(ORAL_THEMES.map((t) => t.weight));
      expect(after.map((t) => t.questionsPerExam)).toEqual(
        ORAL_THEMES.map((t) => t.questionsPerExam),
      );
      expect(after.find((t) => t.name === ORAL_MERGED_THEME_NAME)).toBeUndefined();

      const gewTheme = after.find((t) => t.name === ORAL_GEWERBE_THEME_NAME)!;
      const rdTheme = after.find((t) => t.name === ORAL_RDOESO_THEME_NAME)!;
      const gewIds = await db.oralQuestion.findMany({
        where: { themeId: gewTheme.id },
        select: { id: true, excelId: true },
      });
      expect(gewIds.map((x) => x.excelId).sort()).toEqual([
        "Gewerberecht-01",
        "Gewerberecht-02",
        "Gewerberecht-03",
      ]);
      const rdIds = await db.oralQuestion.findMany({
        where: { themeId: rdTheme.id },
        select: { id: true, excelId: true },
      });
      expect(rdIds.map((x) => x.excelId).sort()).toEqual([
        "MAN-PHASE11-TEST",
        "RdOesO-01",
        "RdOesO-02",
        "RdOesO-03",
      ]);
      expect(await db.oralQuestion.count()).toBe(beforeQuestionCount);

      const afterExam = await db.oralExam.findUniqueOrThrow({
        where: { id: exam.id },
        include: { items: { orderBy: { orderKey: "asc" } } },
      });
      expect(afterExam.scoringVersion).toBe(2);
      expect(afterExam.percent).toBe(10);
      expect(afterExam.result).toBe("Nicht bestanden");
      expect(afterExam.items).toEqual(beforeItems);

      const again = await migrateOralThemes(db);
      expect(again.changed).toBe(false);
      expect(await db.oralTheme.count()).toBe(9);
      expect(await db.oralQuestion.count()).toBe(beforeQuestionCount);
    } finally {
      await db.$disconnect();
      if (fs.existsSync(p11Path)) fs.unlinkSync(p11Path);
    }
  }, 180_000);
});

describe("seedOralPool direct call (admin seed route / CLI)", () => {
  it("repairs a 9-theme database before upserting", async () => {
    const dbPath2 = path.join(os.tmpdir(), `ihk-oral-direct-seed-${Date.now()}.db`);
    if (fs.existsSync(dbPath2)) fs.unlinkSync(dbPath2);
    const env = { ...process.env, DATABASE_URL: `file:${dbPath2}` };
    execSync("npx prisma db push --skip-generate --force-reset --accept-data-loss", {
      cwd: path.resolve(__dirname, ".."),
      stdio: "ignore",
      env,
    });
    const db = new PrismaClient({ datasources: { db: { url: `file:${dbPath2}` } } });
    try {
      await createOldDatabase(db);
      await seedOralPool(db);
      const themes = await db.oralTheme.findMany({ orderBy: { orderKey: "asc" } });
      expect(themes).toHaveLength(9);
      expect(themes.map((t) => t.name)).toEqual(ORAL_THEMES.map((t) => t.name));
      expect(await db.oralQuestion.count()).toBe(SEED_COUNT + 1);
    } finally {
      await db.$disconnect();
      if (fs.existsSync(dbPath2)) fs.unlinkSync(dbPath2);
    }
  }, 180_000);
});

describe("failed initialization is visible", () => {
  it("rejects when the schema is missing instead of reporting a healthy empty pool", async () => {
    const emptyPath = path.join(os.tmpdir(), `ihk-oral-empty-${Date.now()}.db`);
    if (fs.existsSync(emptyPath)) fs.unlinkSync(emptyPath);
    const empty = new PrismaClient({
      datasources: { db: { url: `file:${emptyPath}` } },
    });
    try {
      await expect(ensureOralPoolSeeded(empty)).rejects.toThrow();
    } finally {
      await empty.$disconnect();
      if (fs.existsSync(emptyPath)) fs.unlinkSync(emptyPath);
    }
  });
});
