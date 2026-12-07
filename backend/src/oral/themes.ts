// The 9 oral-exam Themenbereiche with their weights, in fixed order.
//
// Phase 19 (15-question model):
//   - Gewerberecht and Recht der oeffentlichen Sicherheit und Ordnung are two
//     independent themes again (the Phase 11 merge is undone for new exams).
//   - Every exam has exactly 15 questions: the distribution below is fixed and
//     there is no rotating extra question any more.
//   - Three core themes are DOUBLE weighted: BGB, Straf- und Verfahrensrecht
//     and Umgang mit Menschen / Deeskalation.
//
// Weight representation: `weight` is stored as integer UNITS, not percent.
//   - core themes: 2 units each (3 x 2 = 6)
//   - other themes: 1 unit each  (6 x 1 = 6)
//   - total: 12 units = 100 %
// This keeps the column an Int and makes 100 % exact: when every question is
// rated "richtig" the achieved units sum to 12 and 12/12*100 is exactly 100.
// A theme's display percentage is `weight / ORAL_TOTAL_WEIGHT_UNITS * 100`
// (16.666... % for a core theme, 8.333... % for an other theme).
//
// Grading is a weighted percentage (see scoring.ts): a theme's own result
// (achieved fraction of its asked questions) is multiplied by the theme's
// percentage weight. The weight NEVER depends on how many questions of that
// theme were asked, so a theme is scored over the same weight whether it
// contributed one or two questions.
//
// Naming note: theme labels keep the codebase's transliterated spelling
// (oe/ue/ss) so they stay byte-comparable with the existing seed data.
//
// DO NOT change these values without an explicit, documented decision.

export interface OralThemeDef {
  orderKey: number; // 1..9, fixed order key
  name: string; // exact label
  /** Weight in UNITS (2 for core themes, 1 for the others; sum = 12). */
  weight: number;
  /** Exactly this many questions are drawn from this theme on every exam. */
  questionsPerExam: number;
}

/** The three core Themenbereiche: double weight (2 units). */
export const ORAL_CORE_THEME_NAMES = [
  "Buergerliches Gesetzbuch / Jedermannsrechte",
  "Straf- und Verfahrensrecht",
  "Umgang mit Menschen / Deeskalation",
] as const;

/** Themes that contribute exactly one question on every exam. */
export const ORAL_SINGLE_QUESTION_THEME_NAMES = [
  "Datenschutzrecht",
  "Unfallverhuetungsvorschriften",
  "Umgang mit Waffen",
] as const;

/** Standalone Gewerberecht theme (restored after the Phase 11 merge). */
export const ORAL_GEWERBE_THEME_NAME = "Gewerberecht";

/** Standalone Recht-der-oeffentlichen-Sicherheit-und-Ordnung theme. */
export const ORAL_RDOESO_THEME_NAME = "Recht der oeffentlichen Sicherheit und Ordnung";

/**
 * The Phase 11 merged theme name. It is no longer part of the active model,
 * but historical exams carry it as their stored theme snapshot, so the label
 * helpers below still know it. It is never normalised onto a new theme.
 */
export const ORAL_MERGED_THEME_NAME =
  "Recht der oeffentlichen Sicherheit und Ordnung einschliesslich Gewerberecht";

export const ORAL_THEMES: readonly OralThemeDef[] = [
  {
    orderKey: 1,
    name: "Buergerliches Gesetzbuch / Jedermannsrechte",
    weight: 2,
    questionsPerExam: 2,
  },
  { orderKey: 2, name: "Straf- und Verfahrensrecht", weight: 2, questionsPerExam: 2 },
  { orderKey: 3, name: "Umgang mit Menschen / Deeskalation", weight: 2, questionsPerExam: 2 },
  { orderKey: 4, name: ORAL_GEWERBE_THEME_NAME, weight: 1, questionsPerExam: 2 },
  { orderKey: 5, name: ORAL_RDOESO_THEME_NAME, weight: 1, questionsPerExam: 2 },
  { orderKey: 6, name: "Datenschutzrecht", weight: 1, questionsPerExam: 1 },
  { orderKey: 7, name: "Unfallverhuetungsvorschriften", weight: 1, questionsPerExam: 1 },
  { orderKey: 8, name: "Umgang mit Waffen", weight: 1, questionsPerExam: 1 },
  { orderKey: 9, name: "Grundlagen der Sicherheitstechnik", weight: 1, questionsPerExam: 2 },
];

/** Total questions per exam (fixed distribution, no rotation). */
export const ORAL_QUESTIONS_PER_EXAM = ORAL_THEMES.reduce(
  (s, t) => s + t.questionsPerExam,
  0,
); // 15

/** Sum of all theme weights in UNITS. Must be exactly 12 (= 100 %). */
export const ORAL_TOTAL_WEIGHT_UNITS = ORAL_THEMES.reduce((s, t) => s + t.weight, 0);

/** A theme never contributes more than this many questions. */
export const ORAL_MAX_PER_THEME = 2;

/**
 * Legacy theme names mapped to their successor in the current model.
 *
 * Only the retired pre-Phase-11 Gewerberecht label is aliased. The Phase 11
 * merged name is deliberately NOT aliased: mapping it onto one of the two new
 * themes would merge new Gewerberecht and RdOesO questions again. Historical
 * exams keep the merged name as their stored snapshot and are scored with
 * their own scoringVersion.
 */
export const ORAL_LEGACY_THEME_ALIASES: Readonly<Record<string, string>> = {
  "Gewerberecht / Bewachungsverordnung": ORAL_GEWERBE_THEME_NAME,
};

/** Map a (possibly legacy) theme name to the current 9-theme name. */
export function normalizeThemeName(name: string): string {
  return ORAL_LEGACY_THEME_ALIASES[name] ?? name;
}

/**
 * Short display labels for the 9 themes.
 *
 * The stored names are the authoritative Excel spellings and are never
 * changed, but some are too long for a PDF table cell or a narrow phone
 * screen. These labels are DISPLAY ONLY: reports and the UI still key
 * everything by the full stored name. The merged label is retained for
 * historical exam snapshots.
 */
const ORAL_THEME_SHORT: Readonly<Record<string, string>> = {
  "Buergerliches Gesetzbuch / Jedermannsrechte": "BGB / Jedermannsrechte",
  "Straf- und Verfahrensrecht": "Straf- und Verfahrensrecht",
  "Umgang mit Menschen / Deeskalation": "Umgang mit Menschen",
  [ORAL_GEWERBE_THEME_NAME]: "Gewerberecht",
  [ORAL_RDOESO_THEME_NAME]: "Oeff. Sicherheit und Ordnung",
  "Datenschutzrecht": "Datenschutzrecht",
  "Unfallverhuetungsvorschriften": "UVV / DGUV",
  "Umgang mit Waffen": "Umgang mit Waffen",
  "Grundlagen der Sicherheitstechnik": "Sicherheitstechnik",
  [ORAL_MERGED_THEME_NAME]: "Oeff. Sicherheit / Gewerberecht",
};

/** Short label for a theme (falls back to the full stored name). */
export function shortThemeName(name: string): string {
  const normalized = normalizeThemeName(name);
  return ORAL_THEME_SHORT[normalized] ?? normalized;
}

/**
 * Compact abbreviation used in a question heading, e.g. "BGB" in
 * "Frage 1 - BGB". Derived from the short label's first segment.
 */
export function themeAbbreviation(name: string): string {
  const normalized = normalizeThemeName(name);
  const abbr: Record<string, string> = {
    "Buergerliches Gesetzbuch / Jedermannsrechte": "BGB",
    "Straf- und Verfahrensrecht": "StGB",
    "Umgang mit Menschen / Deeskalation": "UmM",
    [ORAL_GEWERBE_THEME_NAME]: "GewO",
    [ORAL_RDOESO_THEME_NAME]: "RdOesO",
    "Datenschutzrecht": "Datenschutz",
    "Unfallverhuetungsvorschriften": "UVV",
    "Umgang mit Waffen": "Waffen",
    "Grundlagen der Sicherheitstechnik": "Sicherheitstechnik",
    [ORAL_MERGED_THEME_NAME]: "RdOesO/GewO",
  };
  return abbr[normalized] ?? shortThemeName(normalized);
}

export function themeByOrder(orderKey: number): OralThemeDef {
  const t = ORAL_THEMES.find((x) => x.orderKey === orderKey);
  if (!t) throw new Error(`unknown oral theme orderKey: ${orderKey}`);
  return t;
}

export function themeByName(name: string): OralThemeDef {
  const wanted = normalizeThemeName(name);
  const t = ORAL_THEMES.find((x) => x.name === wanted);
  if (!t) throw new Error(`unknown oral theme name: ${name}`);
  return t;
}

/** True for the three double-weighted core themes. */
export function isCoreTheme(name: string): boolean {
  return (ORAL_CORE_THEME_NAMES as readonly string[]).includes(normalizeThemeName(name));
}

/** Display percentage of a stored theme weight (units for scoringVersion 3). */
export function themeWeightPercent(weight: number): number {
  return ORAL_TOTAL_WEIGHT_UNITS > 0 ? (weight / ORAL_TOTAL_WEIGHT_UNITS) * 100 : 0;
}
