// Idempotent data repair for the oral theme model.
//
// Handles every historical shape without losing a question, exam, rating,
// answer, note or snapshot:
//
//   * pre-Phase-11 (9 themes, Gewerberecht + RdOesO separate, points weights)
//   * Phase 11–18   (8 themes, Gewerberecht merged into RdOesO, percent weights)
//   * Phase 19      (9 themes, split again, fixed 15-question distribution,
//                    unit weights 2/1 summing to 12)
//
// It runs on every start (production volumes are created with `prisma db push`
// and therefore have no migration history), and is a no-op once the database
// already has the current 9-theme configuration.
//
// The split uses the human-readable Excel id, never a guess about the text:
//   Gewerberecht-*  -> "Gewerberecht"
//   everything else -> "Recht der oeffentlichen Sicherheit und Ordnung"
// Manual questions (MAN-*) that lived in the merged theme stay in the RdOesO
// theme, because there is no source data that could prove a different home.
// They are never deleted and an admin can re-categorise them in the pool
// editor.
//
// scoringVersion classification only downgrades Phase 11 percentage exams that
// still carry legacy POINTS weights (8/12/16) to version 1. Genuine percentage
// exams (weights 18/10/9 or the new units 2/1) are never touched.

import type { Prisma, PrismaClient } from "@prisma/client";
import {
  ORAL_GEWERBE_THEME_NAME,
  ORAL_MERGED_THEME_NAME,
  ORAL_RDOESO_THEME_NAME,
  ORAL_THEMES,
} from "./themes";

const LEGACY_GEWERBE = "Gewerberecht / Bewachungsverordnung";
const LEGACY_RDOESO = "Recht der oeffentlichen Sicherheit und Ordnung";

const CURRENT_THEME_NAMES = new Set(ORAL_THEMES.map((t) => t.name));

// Every weight that a PERCENTAGE exam can legitimately store:
//   Phase 11 percent weights: 18 / 10 / 9
//   Phase 19 unit weights:     2 / 1
// Legacy points exams store per-question point weights 8 / 12 / 16, which are
// outside this set, so they are the only exams that get downgraded.
const KNOWN_PERCENT_WEIGHTS = new Set([1, 2, 9, 10, 18]);

type ThemeRow = {
  id: string;
  orderKey: number;
  name: string;
  weight: number;
  questionsPerExam: number;
  _count: { questions: number };
};

export interface OralThemeMigrationResult {
  changed: boolean;
  themes: number;
  scoringUpdated: number;
  legacyThemesRemoved: number;
}

function isCurrentThemeConfig(theme: ThemeRow): boolean {
  const def = ORAL_THEMES.find((t) => t.name === theme.name);
  return (
    !!def &&
    theme.orderKey === def.orderKey &&
    theme.weight === def.weight &&
    theme.questionsPerExam === def.questionsPerExam
  );
}

/**
 * Apply the current 9-theme structure and the scoring classification.
 *
 * Safe to call on every start: an already-correct database is left untouched
 * (no structural writes) and the function is transactionally atomic.
 */
export async function migrateOralThemes(
  db: PrismaClient,
): Promise<OralThemeMigrationResult> {
  return db.$transaction((tx) => migrateOralThemesTx(tx), {
    maxWait: 30_000,
    timeout: 30_000,
  });
}

async function migrateOralThemesTx(
  tx: Prisma.TransactionClient,
): Promise<OralThemeMigrationResult> {
  let themes = await tx.oralTheme.findMany({
    include: { _count: { select: { questions: true } } },
    orderBy: { orderKey: "asc" },
  });

  const structureCorrect =
    themes.length === ORAL_THEMES.length &&
    themes.every((t) => CURRENT_THEME_NAMES.has(t.name) && isCurrentThemeConfig(t));

  let changed = false;
  let legacyThemesRemoved = 0;

  if (!structureCorrect) {
    const byName = new Map(themes.map((t) => [t.name, t]));

    // orderKey is UNIQUE. Park every existing row outside the final range
    // before any 1..9 key is assigned; otherwise assigning orderKey 4 first
    // collides with the row that still holds it.
    let nextPark = Math.max(0, ...themes.map((t) => t.orderKey)) + 1000;
    for (const theme of themes) {
      await tx.oralTheme.update({
        where: { id: theme.id },
        data: { orderKey: nextPark++ },
      });
    }
    changed = true;

    // Resolve the row each current theme will reuse. Reusing the merged row
    // for RdOesO keeps its id and all non-Gewerberecht questions in place.
    const targetByName = new Map<string, ThemeRow>();
    const rdoesoTarget = byName.get(ORAL_RDOESO_THEME_NAME) ?? byName.get(ORAL_MERGED_THEME_NAME);
    let gewerbeTarget =
      byName.get(ORAL_GEWERBE_THEME_NAME) ?? byName.get(LEGACY_GEWERBE);
    if (gewerbeTarget && rdoesoTarget && gewerbeTarget.id === rdoesoTarget.id) {
      gewerbeTarget = undefined;
    }
    if (rdoesoTarget) targetByName.set(ORAL_RDOESO_THEME_NAME, rdoesoTarget);
    if (gewerbeTarget) targetByName.set(ORAL_GEWERBE_THEME_NAME, gewerbeTarget);
    for (const def of ORAL_THEMES) {
      if (targetByName.has(def.name)) continue;
      const existing = byName.get(def.name);
      if (existing) targetByName.set(def.name, existing);
    }

    // Create any missing target row. Its final orderKey/weight/name is applied
    // below; the parked key only has to be unique.
    const ensureTarget = async (name: string): Promise<ThemeRow> => {
      const existing = targetByName.get(name);
      if (existing) return existing;
      const created = await tx.oralTheme.create({
        data: {
          orderKey: nextPark++,
          name,
          weight: 1,
          questionsPerExam: 1,
        },
        include: { _count: { select: { questions: true } } },
      });
      targetByName.set(name, created);
      return created;
    };
    const gewerbe = await ensureTarget(ORAL_GEWERBE_THEME_NAME);
    const rdoesO = await ensureTarget(ORAL_RDOESO_THEME_NAME);
    for (const def of ORAL_THEMES) await ensureTarget(def.name);

    const targetIds = new Set([...targetByName.values()].map((t) => t.id));

    // Move questions out of every legacy theme row. The Phase 11 merged row
    // may itself be the row reused for RdOesO, so it must be handled before
    // the generic "target rows are already correct" shortcut.
    for (const source of themes) {
      if (source.name === ORAL_MERGED_THEME_NAME) {
        // Phase 11 merge: Gewerberecht questions go back to their own theme,
        // everything else (RdOesO + manual questions) stays with RdOesO.
        const gewerbeQuestions = await tx.oralQuestion.findMany({
          where: { themeId: source.id, excelId: { startsWith: "Gewerberecht-" } },
          select: { id: true },
        });
        if (gewerbeQuestions.length > 0) {
          await tx.oralQuestion.updateMany({
            where: { id: { in: gewerbeQuestions.map((q) => q.id) } },
            data: { themeId: gewerbe.id },
          });
        }
        if (!targetIds.has(source.id)) {
          await tx.oralQuestion.updateMany({
            where: { themeId: source.id },
            data: { themeId: rdoesO.id },
          });
        }
        continue;
      }
      if (targetIds.has(source.id)) continue;

      if (source.name === LEGACY_GEWERBE || source.name === ORAL_GEWERBE_THEME_NAME) {
        await tx.oralQuestion.updateMany({
          where: { themeId: source.id },
          data: { themeId: gewerbe.id },
        });
      } else if (source.name === LEGACY_RDOESO || source.name === ORAL_RDOESO_THEME_NAME) {
        await tx.oralQuestion.updateMany({
          where: { themeId: source.id },
          data: { themeId: rdoesO.id },
        });
      } else {
        const remaining = await tx.oralQuestion.count({ where: { themeId: source.id } });
        if (remaining > 0) {
          throw new Error(
            `oral theme migration: unknown legacy theme "${source.name}" still has ` +
              `${remaining} questions; refusing to delete it`,
          );
        }
      }
    }

    // Delete the now-unused theme rows. Anything still holding questions is a
    // hard error: it would make /themes advertise a stale entry or hide rows.
    const afterMoves = await tx.oralTheme.findMany({
      include: { _count: { select: { questions: true } } },
    });
    for (const theme of afterMoves) {
      if (targetIds.has(theme.id)) continue;
      const remaining = await tx.oralQuestion.count({ where: { themeId: theme.id } });
      if (remaining > 0) {
        throw new Error(
          `oral theme migration: "${theme.name}" still has ${remaining} questions; ` +
            `refusing to delete it`,
        );
      }
      await tx.oralTheme.delete({ where: { id: theme.id } });
      legacyThemesRemoved++;
    }

    // Apply the exact current configuration to every target row.
    for (const def of ORAL_THEMES) {
      const target = targetByName.get(def.name)!;
      await tx.oralTheme.update({
        where: { id: target.id },
        data: {
          name: def.name,
          orderKey: def.orderKey,
          weight: def.weight,
          questionsPerExam: def.questionsPerExam,
        },
      });
    }

    themes = await tx.oralTheme.findMany({
      include: { _count: { select: { questions: true } } },
      orderBy: { orderKey: "asc" },
    });
  }

  // A database created by `db push` received the scoringVersion column with
  // its default 2. Downgrade only exams whose stored item weights prove they
  // belong to the legacy points model. Genuine Phase 11 percentage exams
  // (18/10/9) and Phase 19 unit exams (2/1) are never reclassified.
  let scoringUpdated = 0;
  const exams = await tx.oralExam.findMany({
    where: { scoringVersion: 2 },
    select: { id: true, items: { select: { weight: true } } },
  });
  for (const exam of exams) {
    if (exam.items.length === 0) continue;
    const looksLegacy = exam.items.some((item) => !KNOWN_PERCENT_WEIGHTS.has(item.weight));
    if (!looksLegacy) continue;
    await tx.oralExam.update({
      where: { id: exam.id },
      data: { scoringVersion: 1 },
    });
    scoringUpdated++;
  }

  return {
    changed: changed || scoringUpdated > 0,
    themes: themes.length,
    scoringUpdated,
    legacyThemesRemoved,
  };
}
