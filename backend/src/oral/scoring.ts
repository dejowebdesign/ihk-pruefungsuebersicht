// Oral exam grading — weighted PERCENTAGE model.
//
// The former points system (Excel G8:G20 mirror) was replaced by the weighted
// percentage model requested by the customer. The old points scorer is kept
// below ONLY to keep pre-Phase-11 historical exams (scoringVersion 1) readable
// and recomputable without altering their stored results.
//
// Two percentage variants exist:
//   scoringVersion 2 — Phase 11: the stored item weight IS a percentage
//                      (18/10/9, sum 100).
//   scoringVersion 3 — Phase 19: the stored item weight is an integer UNIT
//                      (2 for core themes, 1 for the others, sum 12 = 100 %).
// `scoreExam` takes the unit total as an option. Its default (100) keeps the
// Phase 11 maths byte-identical.
//
// Percentage model (3 steps, no premature rounding):
//   Step 1  theme result = (sum of achieved rating factors)
//                        / (number of asked questions of that theme)   -> 0..1
//   Step 2  contribution = theme result * theme weight %              (pp)
//   Step 3  total        = sum of achieved units / total units * 100  (0..100)
//
// Rating factors (3-stage Bewertung, see B1):
//   richtig           -> 1.0  (100 % of the question's value)
//   teilweise richtig -> 0.5  ( 50 %)
//   falsch / unrated  -> 0    (  0 %; unanswered counts as wrong)
//
// The theme weight is INDEPENDENT of how many questions were asked, so a theme
// asked twice is still scored over the same weight as when asked once.
//
// The total is computed from the raw weights (units), not from the rounded
// display percentages. With 12 units and only 1/2 questions per theme every
// intermediate value is a multiple of 0.25, and an all-correct exam is exactly
// 12/12*100 = 100 — no rounding drift.

import { ORAL_TOTAL_WEIGHT_UNITS } from "./themes";

export type Rating = "richtig" | "teilweise richtig" | "falsch";

export const RATINGS: readonly Rating[] = [
  "richtig",
  "teilweise richtig",
  "falsch",
] as const;

export function isRating(v: unknown): v is Rating {
  return v === "richtig" || v === "teilweise richtig" || v === "falsch";
}

/** Achieved fraction of a single question's value (0, 0.5 or 1). */
export function questionFactor(rating: Rating | null | undefined): number {
  if (rating === "richtig") return 1;
  if (rating === "teilweise richtig") return 0.5;
  return 0; // "falsch" or not yet rated
}

/** Pass mark: 50 % — the old 50-of-100-points threshold transferred 1:1. */
export const ORAL_PASS_PERCENT = 50;

export interface ThemeScore {
  themeName: string;
  /** Theme weight in percent (fixed, independent of the question count). */
  weight: number;
  /** How many questions of this theme were asked (1 or 2). */
  asked: number;
  /** Sum of achieved rating factors. */
  achieved: number;
  /** Theme result in percent (0..100) = achieved / asked * 100. */
  percent: number;
  /** Weighted contribution in percentage points = achieved / asked * weight. */
  contribution: number;
}

export interface ScoredExam {
  /** Total result in percent (0..100). */
  percent: number;
  result: "Bestanden" | "Nicht bestanden";
  /** Per-theme breakdown, in the order themes first appear. */
  themes: ThemeScore[];
}

export interface ScoreItem {
  themeName: string;
  weight: number;
  rating: Rating | null;
}

export interface ScoreOptions {
  /**
   * Sum of the stored weights that represents 100 %.
   *   - 100 for scoringVersion 2 (weight is already a percentage),
   *   - ORAL_TOTAL_WEIGHT_UNITS (12) for scoringVersion 3 (weight is a unit).
   */
  totalUnits?: number;
}

/**
 * Weighted percentage score of an exam from its (snapshotted) items.
 *
 * `totalUnits` defaults to 100 so existing Phase 11 callers/tests keep the
 * exact same numbers. New (scoringVersion 3) exams pass the unit total.
 */
export function scoreExam(
  items: ReadonlyArray<ScoreItem>,
  options: ScoreOptions = {},
): ScoredExam {
  const totalUnits = options.totalUnits ?? 100;
  const byTheme = new Map<string, { weight: number; asked: number; achieved: number }>();
  for (const it of items) {
    const cur = byTheme.get(it.themeName) ?? { weight: it.weight, asked: 0, achieved: 0 };
    cur.asked += 1;
    cur.achieved += questionFactor(it.rating);
    byTheme.set(it.themeName, cur);
  }

  const themes: ThemeScore[] = [];
  let achievedUnits = 0;
  for (const [themeName, t] of byTheme) {
    const result = t.asked > 0 ? t.achieved / t.asked : 0; // 0..1
    const weightPercent = totalUnits > 0 ? (t.weight / totalUnits) * 100 : 0;
    achievedUnits += result * t.weight;
    themes.push({
      themeName,
      weight: weightPercent,
      asked: t.asked,
      achieved: t.achieved,
      percent: result * 100,
      contribution: result * weightPercent,
    });
  }

  const percent = totalUnits > 0 ? (achievedUnits / totalUnits) * 100 : 0;
  return { percent, result: passResult(percent), themes };
}

/**
 * Convert a stored weight to its display percentage for an exam's scoring
 * version. Version 3 stores units; versions 1 and 2 store percentages/points
 * and are returned unchanged.
 */
export function weightPercentForVersion(weight: number, scoringVersion: number): number {
  if (scoringVersion >= 3) return (weight / ORAL_TOTAL_WEIGHT_UNITS) * 100;
  return weight;
}

/** Bestehensstatus: >= 50 % (the former 50-of-100-points rule). */
export function passResult(
  percent: number,
  threshold: number = ORAL_PASS_PERCENT,
): "Bestanden" | "Nicht bestanden" {
  return percent >= threshold ? "Bestanden" : "Nicht bestanden";
}

// ─────────────────────────────────────────────────────────────────────────
// Legacy points scorer (scoringVersion 1) — pre-Phase-11 exams only.
//
// Kept so a historical exam can still be recomputed with the rules it was
// graded under. New exams never use these functions.
// ─────────────────────────────────────────────────────────────────────────

export const ORAL_MAX_POINTS = 100;
export const ORAL_PASS_THRESHOLD = 50; // legacy: G18 >= 50

/** Legacy per-question points (Excel Pruefung!G formula). */
export function questionPoints(weight: number, rating: Rating | null | undefined): number {
  if (rating === "richtig") return weight;
  if (rating === "teilweise richtig") return weight / 2;
  return 0;
}

/** Legacy total points (Excel G18 = SUM(G8:G15)). */
export function totalPoints(
  items: ReadonlyArray<{ weight: number; rating: Rating | null }>,
): number {
  return items.reduce((sum, it) => sum + questionPoints(it.weight, it.rating), 0);
}

/** Legacy percent (Excel G19 = G18/G17), expressed as 0..100. */
export function percentValue(total: number, max: number = ORAL_MAX_POINTS): number {
  if (max <= 0) return 0;
  return (total * 100) / max;
}

export interface LegacyScoredExam {
  maxPoints: number;
  totalPoints: number;
  percent: number;
  result: "Bestanden" | "Nicht bestanden";
}

/** Legacy full scoring (scoringVersion 1 exams). */
export function scoreExamLegacy(
  items: ReadonlyArray<{ weight: number; rating: Rating | null }>,
  max: number = ORAL_MAX_POINTS,
): LegacyScoredExam {
  const total = totalPoints(items);
  return {
    maxPoints: max,
    totalPoints: total,
    percent: percentValue(total, max),
    result: total >= ORAL_PASS_THRESHOLD ? "Bestanden" : "Nicht bestanden",
  };
}
