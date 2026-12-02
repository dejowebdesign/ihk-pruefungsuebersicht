// One-time data repair for databases created before Phase 11.
//
// The production volume was originally created with `prisma db push`, so it
// has no `_prisma_migrations` history. A blind `prisma migrate deploy` fails
// with P3005 on such a database. This module therefore performs the same
// data-only migration as `20261101000000_percent_scoring_8_themes`, but in an
// idempotent application transaction:
//
//   * park every existing orderKey before assigning 1..8 (orderKey is UNIQUE),
//   * merge "Gewerberecht / Bewachungsverordnung" into the RdOesO theme,
//   * apply the exact ORAL_THEMES weights/questionsPerExam/orderKey,
//   * remove legacy themes only after they are demonstrably empty,
//   * classify historical points exams without touching newer percent exams.
//
// No question, exam, item, rating, answer, note or snapshot is deleted or
// rewritten. The only rows changed are theme metadata, OralQuestion.themeId
// (for the merge) and OralExam.scoringVersion (only when the stored item
// weights prove the exam belongs to the legacy points model).

import type { Prisma, PrismaClient } from "@prisma/client";
import { ORAL_MERGED_THEME_NAME, ORAL_THEMES } from "./themes";

const LEGACY_GEWERBE = "Gewerberecht / Bewachungsverordnung";
const LEGACY_RDOESO = "Recht der oeffentlichen Sicherheit und Ordnung";

const CURRENT_THEME_NAMES = new Set(ORAL_THEMES.map((t) => t.name));
// The legacy model stored per-question POINTS (e.g. 4/6/8/12/16), while the
// current model stores one of these theme weights on every item. Any item
// outside this set therefore proves a pre-Phase-11 exam.
const CURRENT_THEME_WEIGHTS = new Set(ORAL_THEMES.map((t) => t.weight));

type ThemeWithCount = {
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

function isCurrentThemeConfig(theme: ThemeWithCount): boolean {
  const def = ORAL_THEMES.find((t) => t.name === theme.name);
  return (
    !!def &&
    theme.orderKey === def.orderKey &&
    theme.weight === def.weight &&
    theme.questionsPerExam === def.questionsPerExam
  );
}

/**
 * Apply the Phase 11 theme structure and the legacy scoring classification.
 *
 * Safe to call on every start: an already-correct database is left untouched
 * (no writes at all) and the function is transactionally atomic.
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

  const hasOnlyCurrentThemes = themes.every((t) => CURRENT_THEME_NAMES.has(t.name));
  const structureCorrect =
    themes.length === ORAL_THEMES.length &&
    hasOnlyCurrentThemes &&
    themes.every(isCurrentThemeConfig);

  let changed = false;
  let legacyThemesRemoved = 0;

  if (!structureCorrect) {
    // orderKey is UNIQUE. Move every existing row outside the final range
    // first; only then can the new 1..8 keys be assigned without colliding.
    // The target range is based on the current maximum, so it also works if a
    // previous repair already parked some rows at 90..98 or similar.
    let parkKey = Math.max(0, ...themes.map((t) => t.orderKey)) + 1000;
    for (const theme of themes) {
      await tx.oralTheme.update({
        where: { id: theme.id },
        data: { orderKey: parkKey++ },
      });
    }
    changed = true;

    const byName = new Map(themes.map((t) => [t.name, t]));
    const merged = byName.get(ORAL_MERGED_THEME_NAME);
    const legacyRdoesO = byName.get(LEGACY_RDOESO);
    const legacyGewerbe = byName.get(LEGACY_GEWERBE);

    // Reuse the old RdOesO row when it exists (keeps its id), otherwise use an
    // already-created merged row, otherwise create the merged row.
    let mergedTarget: { id: string } | undefined = merged ?? legacyRdoesO;
    if (!mergedTarget) {
      mergedTarget = await tx.oralTheme.create({
        data: {
          orderKey: 4,
          name: ORAL_MERGED_THEME_NAME,
          weight: 10,
          questionsPerExam: 2,
        },
      });
    }

    // Move every question (active or archived) from the two legacy themes to
    // the merged theme. No question row is created, duplicated or deleted.
    for (const legacy of [legacyGewerbe, legacyRdoesO]) {
      if (!legacy || legacy.id === mergedTarget.id) continue;
      await tx.oralQuestion.updateMany({
        where: { themeId: legacy.id },
        data: { themeId: mergedTarget.id },
      });
    }

    // Apply the exact current theme configuration. Missing themes are created;
    // existing themes are updated by id, so no current question loses its
    // relation.
    for (const def of ORAL_THEMES) {
      if (def.name === ORAL_MERGED_THEME_NAME) {
        await tx.oralTheme.update({
          where: { id: mergedTarget.id },
          data: {
            name: def.name,
            orderKey: def.orderKey,
            weight: def.weight,
            questionsPerExam: def.questionsPerExam,
          },
        });
        continue;
      }
      const existing = byName.get(def.name);
      if (existing) {
        await tx.oralTheme.update({
          where: { id: existing.id },
          data: {
            orderKey: def.orderKey,
            weight: def.weight,
            questionsPerExam: def.questionsPerExam,
          },
        });
      } else {
        await tx.oralTheme.create({
          data: {
            orderKey: def.orderKey,
            name: def.name,
            weight: def.weight,
            questionsPerExam: def.questionsPerExam,
          },
        });
      }
    }

    // Legacy themes may only be removed once they are empty. Any non-empty
    // theme outside the current model is a hard error: it would leave
    // questions invisible or make /themes advertise a ninth entry. The
    // transaction then rolls back completely.
    const after = await tx.oralTheme.findMany({
      include: { _count: { select: { questions: true } } },
    });
    const currentIds = new Set(
      after.filter((t) => CURRENT_THEME_NAMES.has(t.name)).map((t) => t.id),
    );
    for (const theme of after) {
      if (currentIds.has(theme.id)) continue;
      const remaining = await tx.oralQuestion.count({ where: { themeId: theme.id } });
      if (remaining > 0) {
        throw new Error(
          `oral theme migration: "${theme.name}" still has ${remaining} questions; refusing to delete it`,
        );
      }
      await tx.oralTheme.delete({ where: { id: theme.id } });
      legacyThemesRemoved++;
    }

    themes = await tx.oralTheme.findMany({
      include: { _count: { select: { questions: true } } },
      orderBy: { orderKey: "asc" },
    });
  }

  // A database created by `db push` received the new scoringVersion column with
  // its default 2. The Phase 11 SQL migration used to set every pre-existing
  // exam back to 1. Do that only where the stored item weights prove the exam
  // was created under the points model; never touch a genuine percent exam.
  let scoringUpdated = 0;
  const exams = await tx.oralExam.findMany({
    where: { scoringVersion: 2 },
    select: {
      id: true,
      scoringVersion: true,
      items: { select: { weight: true } },
    },
  });
  for (const exam of exams) {
    if (exam.scoringVersion !== 2 || exam.items.length === 0) continue;
    const looksLegacy = exam.items.some((item) => !CURRENT_THEME_WEIGHTS.has(item.weight));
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
