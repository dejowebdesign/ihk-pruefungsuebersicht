// Display metadata for exam-focus values. The numeric stage stays the source of
// truth; the text and colour are always rendered together.

export const WEIGHT_LEVEL_MAX = 5;

export interface RiskMeta {
  level: number | null;
  label: string;
  className: string;
}

const RISK_LABELS = ["Sehr gering", "Gering", "Mittel", "Hoch", "Sehr hoch"];

export function riskMeta(level: number | null | undefined): RiskMeta {
  if (level === null || level === undefined || !Number.isInteger(level) || level < 1 || level > 5) {
    return { level: null, label: "Nicht hinterlegt", className: "focus-risk--unknown" };
  }
  return {
    level,
    label: RISK_LABELS[level - 1],
    className: `focus-risk--${level}`,
  };
}

export function clampWeightLevel(level: number | null | undefined): number {
  if (level === null || level === undefined || !Number.isFinite(level)) return 0;
  return Math.min(WEIGHT_LEVEL_MAX, Math.max(0, Math.round(level)));
}

export function weightMetricLabel(metric: string): string {
  return /wahrschein/i.test(metric) ? "Wahrscheinlichkeit" : "Gewichtung";
}

export function splitMainFocus(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}
