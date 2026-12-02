// Seed the oral-exam pool (themes + questions) from the Excel-derived JSON.
//
// Idempotent: matches by excelId/theme name, upserts, never deletes. Safe to
// run repeatedly. The public IHK `Question`/`CaseExample` tables are NOT
// touched — the oral pool is fully separate.

import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { ORAL_THEMES } from "./themes";
import { migrateOralThemes } from "./migrate-themes";
import seedRaw from "../../prisma/seed/oral-questions.json";

type SeedRow = {
  excelId: string;
  thema: string;
  nr?: number | null;
  quelle?: string | null;
  frage: string;
  erw?: string | null;
  geprueft?: string | null;
};

const seedRows = seedRaw as SeedRow[];
const seedExcelIds = new Set(seedRows.map((r) => r.excelId));

/**
 * True when a pool row originates from the shipped seed file. Such a row is
 * archived instead of physically deleted, because the seeder must never
 * resurrect a deliberately removed question on the next restart.
 */
export function isSeedQuestion(excelId: string): boolean {
  return seedExcelIds.has(excelId);
}

/** Stable content fingerprint of the shipped seed file (for logging/diagnostics). */
export function seedFingerprint(rows: SeedRow[] = seedRows): string {
  const h = createHash("sha256");
  for (const r of rows) h.update(`${r.excelId}\u0000${r.frage}\u0000${r.erw ?? ""}\u0000${r.thema}\n`);
  return h.digest("hex").slice(0, 16);
}

/**
 * Does the stored pool already match the shipped seed file, field for field?
 *
 * Content comparison (not a row count) is what makes text corrections land on
 * an already-populated production DB: `ensureOralPoolSeeded` used to skip as
 * soon as `count() >= seedRows.length`, so a corrected question text in the
 * JSON never reached a database that already had all 341 rows.
 */
async function poolMatchesSeed(db: PrismaClient): Promise<boolean> {
  const stored = await db.oralQuestion.findMany({
    select: {
      excelId: true,
      question: true,
      answer: true,
      nr: true,
      source: true,
      theme: { select: { name: true } },
    },
  });
  // Extra rows are legitimate (manual questions, archived seed questions).
  // Only a MISSING seed row forces a seed pass; archived rows still count as
  // present, so a deliberate archive is never undone by a restart.
  const byId = new Map(stored.map((r) => [r.excelId, r]));
  for (const s of seedRows) {
    const r = byId.get(s.excelId);
    if (!r) return false;
    if (r.question !== s.frage) return false;
    if ((r.answer ?? null) !== (s.erw ?? null)) return false;
    // The theme must match too: a pure re-categorisation (e.g. the Phase 11
    // Gewerberecht merge) changes no question text, so comparing only the text
    // would leave an already-populated database on the old categorisation.
    if (r.theme.name !== s.thema) return false;
  }
  // Any legacy theme row left over from an earlier model must not linger, or
  // /themes would advertise a 9th theme. (Removed by seedOralPool.)
  const legacy = await db.oralTheme.count({
    where: { name: { notIn: ORAL_THEMES.map((t) => t.name) } },
  });
  if (legacy > 0) return false;
  return true;
}

/** Upsert themes + questions for the oral exam pool. Returns counts. */
export async function seedOralPool(
  db: PrismaClient,
  rows: SeedRow[] = seedRows,
  options: { migrateThemes?: boolean } = {},
): Promise<{ themes: number; questions: number }> {
  // Repair a pre-Phase-11 9-theme database before touching orderKey/name. The
  // startup path calls this through ensureOralPoolSeeded; the admin seed route
  // and the CLI seeder call it directly, so the repair must live here too.
  if (options.migrateThemes !== false) await migrateOralThemes(db);

  // 1) Themes, keyed by name + orderKey.
  for (const t of ORAL_THEMES) {
    await db.oralTheme.upsert({
      where: { name: t.name },
      create: {
        orderKey: t.orderKey,
        name: t.name,
        weight: t.weight,
        questionsPerExam: t.questionsPerExam,
      },
      update: { orderKey: t.orderKey, weight: t.weight, questionsPerExam: t.questionsPerExam },
    });
  }

  // 1b) Remove theme rows that are no longer part of the model (e.g. the
  // pre-Phase-11 "Gewerberecht / Bewachungsverordnung" after its questions were
  // merged into the RdOesO theme). Only EMPTY rows are deleted — a theme that
  // still holds questions is left alone so no question can ever be orphaned.
  const currentNames = ORAL_THEMES.map((t) => t.name);
  const stale = await db.oralTheme.findMany({
    where: { name: { notIn: currentNames } },
    select: { id: true, _count: { select: { questions: true } } },
  });
  for (const st of stale) {
    if (st._count.questions === 0) {
      await db.oralTheme.delete({ where: { id: st.id } });
    }
  }

  // 2) Questions, keyed by excelId.
  let questions = 0;
  for (const row of rows) {
    const theme = await db.oralTheme.findUnique({ where: { name: row.thema } });
    if (!theme) {
      throw new Error(`seed: unknown oral theme "${row.thema}" for ${row.excelId}`);
    }
    await db.oralQuestion.upsert({
      where: { excelId: row.excelId },
      create: {
        excelId: row.excelId,
        themeId: theme.id,
        nr: row.nr ?? null,
        source: row.quelle ?? null,
        question: row.frage,
        answer: row.erw ?? null,
        checked: row.geprueft ?? null,
      },
      update: {
        themeId: theme.id,
        nr: row.nr ?? null,
        source: row.quelle ?? null,
        question: row.frage,
        answer: row.erw ?? null,
        checked: row.geprueft ?? null,
      },
    });
    questions++;
  }

  return { themes: ORAL_THEMES.length, questions };
}

/**
 * Startup self-bootstrap for the oral question pool.
 *
 * Why this exists: a fresh production/Docker deploy starts from an empty
 * SQLite volume. `docker-entrypoint.sh` runs `prisma db push` (creates the
 * tables) but nothing populates them, so `createExam` throws
 * "oral question pool is empty — run seed first". The oral pool is reference
 * data baked into the image (oral-questions.json) — distinct from the live
 * IHK import bootstrapped by `maybeInitialImport` — so it must be seeded
 * independently and automatically.
 *
 * Idempotent & restart-safe:
 *   - Compares the STORED pool against the shipped seed file field for field.
 *     A fully up-to-date pool short-circuits (one query); a pool that is
 *     missing rows *or* carries outdated question/answer text triggers the
 *     upsert pass, so text corrections reach an already-populated database.
 *   - `seedOralPool` upserts by unique `excelId`/`name`, so the correction run
 *     can never duplicate rows, delete rows, or change a question's `id` —
 *     historical exams keep pointing at the same question rows.
 *   - OralExamQuestion/OralCandidate are never touched here. The only exam
 *     field the migration may correct is `scoringVersion` (legacy points
 *     exams), so ratings, points, weights, results and snapshots stay intact.
 *
 * The caller (serve.ts) treats a failure as a startup failure: the API must not
 * report a healthy state while the oral pool is still in the old 9-theme shape.
 * The repair itself is transactional and idempotent; a retry after a transient
 * SQLite error is safe.
 */
export async function ensureOralPoolSeeded(
  db: PrismaClient,
): Promise<{
  themes: number;
  questions: number;
  seeded: boolean;
  repaired: boolean;
}> {
  // Run the Phase 11 data repair before poolMatchesSeed. Otherwise a database
  // with 604 rows but the old orderKey/name structure could be considered
  // "current" and skip the seed.
  const migration = await migrateOralThemes(db);
  const existing = await db.oralQuestion.count();
  if (existing > 0 && (await poolMatchesSeed(db))) {
    return {
      themes: ORAL_THEMES.length,
      questions: existing,
      seeded: false,
      repaired: migration.changed,
    };
  }
  const res = await seedOralPool(db, seedRows, { migrateThemes: false });
  return { ...res, seeded: true, repaired: migration.changed };
}
