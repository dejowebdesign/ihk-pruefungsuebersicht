// Parser for the exam-focus blocks in a city IHK sheet.
//
// The source has no fixed row positions: every sheet may place the two tables
// differently. We therefore locate them by their headers ("Themengebiet" /
// "Risiko" and "Bereich" / "Gewichtung"|"Wahrscheinlichkeit") and read until
// the next section. Nothing is invented: missing or unreadable values stay
// null and produce a warning.

import type { SheetJson } from "./types";

export const RISK_LABELS: Record<number, string> = {
  1: "Sehr gering",
  2: "Gering",
  3: "Mittel",
  4: "Hoch",
  5: "Sehr hoch",
};

export function riskLabel(level: number | null | undefined): string | null {
  if (level === null || level === undefined) return null;
  return RISK_LABELS[level] ?? null;
}

export interface ExamFocusTopic {
  name: string;
  riskLevel: number | null;
  riskRaw: string | null;
  reason: string | null;
  sortOrder: number;
  sourceRowNumber: number;
}

export interface ExamFocusWeight {
  area: string;
  metric: string;
  weightRaw: string | null;
  weightLevel: number | null;
  trend: string | null;
  sortOrder: number;
  sourceRowNumber: number;
}

export interface ExamFocusData {
  mainFocusRaw: string | null;
  mainFocusItems: string[];
  mainFocusRowNumber: number | null;
  topics: ExamFocusTopic[];
  weights: ExamFocusWeight[];
  warnings: string[];
}

/** The source labels its tables with small spelling/suffix variants. */
function normalizeHeader(value: unknown): string {
  return value === null || value === undefined
    ? ""
    : String(value).replace(/\s+/g, " ").trim().toLowerCase();
}

function cell(row: unknown[] | null | undefined, index: number): string | null {
  if (!row || index >= row.length) return null;
  const value = row[index];
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}

function isThemeHeader(row: unknown[] | null | undefined): boolean {
  if (!row) return false;
  return normalizeHeader(row[0]) === "themengebiet" && normalizeHeader(row[1]).startsWith("risiko");
}

function isWeightHeader(row: unknown[] | null | undefined): boolean {
  if (!row) return false;
  const metric = normalizeHeader(row[1]);
  return (
    normalizeHeader(row[0]) === "bereich" &&
    (metric.startsWith("gewichtung") || metric.startsWith("wahrscheinlichkeit"))
  );
}

function isSectionEnd(value: string | null): boolean {
  if (!value) return true;
  const normalized = normalizeHeader(value);
  return (
    normalized.startsWith("risikostufe") ||
    normalized === "bereich" ||
    normalized === "themengebiet"
  );
}

/** Read the first numeric risk stage 1..5 from a cell like "🟠 3" or "🔴🔴 5". */
export function parseRiskLevel(raw: string | null): number | null {
  if (!raw) return null;
  const match = raw.match(/(?:^|\D)([1-5])(?:\D|$)/);
  return match ? Number(match[1]) : null;
}

/**
 * Weight cells are qualitative red-circle marks in the source (e.g. "🔴🔴🔴").
 * A numeric value, if the source ever provides one, wins unchanged. Otherwise
 * the number of markers is the actual displayed stage. No percentage is derived.
 */
export function parseWeightLevel(raw: string | null): number | null {
  if (!raw) return null;
  const numeric = raw.match(/(?:^|\D)([1-5])(?:\D|$)/);
  if (numeric) return Number(numeric[1]);
  const markers = Array.from(raw).filter((ch) => "🟢🟡🟠🔴".includes(ch)).length;
  return markers > 0 ? Math.min(5, markers) : null;
}

function splitMainFocus(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Parse one city sheet. Header-driven, so row positions and the two header
 * spellings ("Gewichtung" / "Wahrscheinlichkeit") do not matter.
 */
export function extractExamFocus(sheet: SheetJson): ExamFocusData {
  const rows = sheet.rows ?? [];
  const warnings: string[] = [];

  let mainFocusRaw: string | null = null;
  let mainFocusRowNumber: number | null = null;
  let themeHeaderIndex: number | null = null;
  let weightHeaderIndex: number | null = null;

  rows.forEach((row, index) => {
    const label = normalizeHeader(row?.[1]);
    if (mainFocusRowNumber === null && label === "hauptschwerpunkte") {
      mainFocusRaw = cell(row, 2);
      mainFocusRowNumber = index + 1;
    }
    if (themeHeaderIndex === null && isThemeHeader(row)) themeHeaderIndex = index;
    if (weightHeaderIndex === null && isWeightHeader(row)) weightHeaderIndex = index;
  });

  const topics: ExamFocusTopic[] = [];
  if (themeHeaderIndex === null) {
    warnings.push("Keine Themengebiet-Tabelle gefunden.");
  } else {
    for (let i = themeHeaderIndex + 1; i < rows.length; i++) {
      const row = rows[i];
      // Some sheets repeat the header row with the legend in column D.
      if (isThemeHeader(row)) continue;
      if (isWeightHeader(row)) break;
      const name = cell(row, 0);
      if (isSectionEnd(name)) break;
      const riskRaw = cell(row, 1);
      const reason = cell(row, 2);
      const riskLevel = parseRiskLevel(riskRaw);
      if (riskRaw && riskLevel === null) {
        warnings.push(`Risikostufe bei "${name}" nicht interpretierbar: "${riskRaw}".`);
      }
      topics.push({
        name: name as string,
        riskLevel,
        riskRaw,
        // The source occasionally labels the third column "TRENDENTWICKLUNG"
        // instead of "Begründung"; keep the text with its topic either way.
        reason,
        sortOrder: topics.length + 1,
        sourceRowNumber: i + 1,
      });
    }
    if (topics.length === 0) warnings.push("Themengebiet-Tabelle ohne Datenzeilen.");
  }

  const weights: ExamFocusWeight[] = [];
  if (weightHeaderIndex === null) {
    warnings.push("Keine Gewichtungstabelle gefunden.");
  } else {
    const header = rows[weightHeaderIndex];
    const metric = cell(header, 1) ?? "Gewichtung";
    for (let i = weightHeaderIndex + 1; i < rows.length; i++) {
      const row = rows[i];
      if (isWeightHeader(row)) continue;
      if (isThemeHeader(row)) break;
      const area = cell(row, 0);
      if (isSectionEnd(area)) break;
      const weightRaw = cell(row, 1);
      const trend = cell(row, 2);
      const weightLevel = parseWeightLevel(weightRaw);
      if (weightRaw && weightLevel === null) {
        warnings.push(`Gewichtung bei "${area}" nicht interpretierbar: "${weightRaw}".`);
      }
      weights.push({
        area: area as string,
        metric,
        weightRaw,
        weightLevel,
        trend,
        sortOrder: weights.length + 1,
        sourceRowNumber: i + 1,
      });
    }
    if (weights.length === 0) warnings.push("Gewichtungstabelle ohne Datenzeilen.");
  }

  if (!mainFocusRaw && topics.length === 0 && weights.length === 0) {
    warnings.push("Keine Prüfungsschwerpunkte in der Quelle gefunden.");
  }

  return {
    mainFocusRaw,
    mainFocusItems: splitMainFocus(mainFocusRaw),
    mainFocusRowNumber,
    topics,
    weights,
    warnings,
  };
}

/**
 * Some overview rows use a different short name than their city sheet. These
 * aliases are explicit, so no fuzzy matching can attach data to the wrong IHK.
 */
const SHEET_LOCATION_ALIASES: Record<string, string[]> = {
  "Lahn-Dill": ["Lahn-Dill", "Wetzlar"],
  Ludwigshafen: ["Pfalz(Ludwigshafen)"],
  VSW_Mainz: ["VSW Mainz"],
};

export function locationShortNamesForSheet(sheetName: string): string[] {
  return SHEET_LOCATION_ALIASES[sheetName] ?? [sheetName];
}

export function isCitySheet(sheetName: string): boolean {
  return !["Übersicht", "Master_Fragen_Muendlich", "Master_TOP_Fallbeispiele", "Häufige_Fehler"].includes(
    sheetName,
  );
}
