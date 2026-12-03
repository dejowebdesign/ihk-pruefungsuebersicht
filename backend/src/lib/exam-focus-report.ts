// Verifiable data-quality report for the imported exam-focus blocks.
// Counts only actual imported values; a missing value is never reported as a
// successful import.

import type { PrismaClient } from "@prisma/client";

export interface ExamFocusMissing {
  ihkShortName: string;
  missing: string[];
}

export interface ExamFocusUnparseable {
  ihkShortName: string;
  warnings: string[];
}

export interface ExamFocusReport {
  importRunId: string;
  totalLocations: number;
  processedLocations: number;
  withMainFocus: number;
  withTopics: number;
  withRiskLevels: number;
  withWeights: number;
  withTrends: number;
  withReasons: number;
  missing: ExamFocusMissing[];
  unparseable: ExamFocusUnparseable[];
  emptyTables: ExamFocusUnparseable[];
  topicCount: number;
  weightCount: number;
}

function parseJsonArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function buildExamFocusReport(
  db: PrismaClient,
  importRunId: string,
): Promise<ExamFocusReport> {
  const locations = await db.ihkLocation.findMany({
    where: { importRunId },
    orderBy: { nr: "asc" },
    select: {
      ihkShortName: true,
      examFocus: {
        select: {
          mainFocusRaw: true,
          parseWarnings: true,
          topics: { select: { riskLevel: true, reason: true } },
          weights: { select: { trend: true } },
        },
      },
    },
  });

  let processedLocations = 0;
  let withMainFocus = 0;
  let withTopics = 0;
  let withRiskLevels = 0;
  let withWeights = 0;
  let withTrends = 0;
  let withReasons = 0;
  let topicCount = 0;
  let weightCount = 0;
  const missing: ExamFocusMissing[] = [];
  const unparseable: ExamFocusUnparseable[] = [];
  const emptyTables: ExamFocusUnparseable[] = [];

  for (const location of locations) {
    const focus = location.examFocus;
    if (focus) processedLocations++;
    const topics = focus?.topics ?? [];
    const weights = focus?.weights ?? [];
    topicCount += topics.length;
    weightCount += weights.length;

    const hasMainFocus = Boolean(focus?.mainFocusRaw);
    const hasTopics = topics.length > 0;
    const hasRisk = topics.some((t) => t.riskLevel !== null && t.riskLevel !== undefined);
    const hasWeights = weights.length > 0;
    const hasTrends = weights.some((w) => Boolean(w.trend));
    const hasReasons = topics.some((t) => Boolean(t.reason));
    if (hasMainFocus) withMainFocus++;
    if (hasTopics) withTopics++;
    if (hasRisk) withRiskLevels++;
    if (hasWeights) withWeights++;
    if (hasTrends) withTrends++;
    if (hasReasons) withReasons++;

    const missingFields: string[] = [];
    if (!hasMainFocus) missingFields.push("Hauptschwerpunkte");
    if (!hasTopics) missingFields.push("Themengebiete");
    else if (!hasRisk) missingFields.push("Risikostufen");
    if (!hasWeights) missingFields.push("Gewichtung");
    else if (!hasTrends) missingFields.push("Trends");
    if (!hasReasons) missingFields.push("Begründungen");
    if (missingFields.length) {
      missing.push({ ihkShortName: location.ihkShortName, missing: missingFields });
    }

    const warnings = parseJsonArray(focus?.parseWarnings ?? null);
    const notReadable = warnings.filter((w) => w.includes("nicht interpretierbar"));
    if (notReadable.length) unparseable.push({ ihkShortName: location.ihkShortName, warnings: notReadable });
    const empty = warnings.filter((w) => w.includes("ohne Datenzeilen"));
    if (empty.length) emptyTables.push({ ihkShortName: location.ihkShortName, warnings: empty });
  }

  return {
    importRunId,
    totalLocations: locations.length,
    processedLocations,
    withMainFocus,
    withTopics,
    withRiskLevels,
    withWeights,
    withTrends,
    withReasons,
    missing,
    unparseable,
    emptyTables,
    topicCount,
    weightCount,
  };
}

export function formatExamFocusReport(report: ExamFocusReport): string {
  const lines: string[] = [
    "# IHK-Prüfungsschwerpunkte — Importbericht",
    "",
    `ImportRun: \`${report.importRunId}\``,
    "",
    "## Abdeckung",
    "",
    `- Gefundene IHK-Standorte: **${report.totalLocations}**`,
    `- Verarbeitete Standorte (mit Fokus-Datensatz): **${report.processedLocations}**`,
    `- Standorte mit Hauptschwerpunkten: **${report.withMainFocus}**`,
    `- Standorte mit Themengebieten: **${report.withTopics}**`,
    `- Standorte mit Risikoeinstufungen: **${report.withRiskLevels}**`,
    `- Standorte mit Gewichtungsdaten: **${report.withWeights}**`,
    `- Standorte mit Trends: **${report.withTrends}**`,
    `- Standorte mit Begründungen: **${report.withReasons}**`,
    `- Importierte Themengebiete: **${report.topicCount}**`,
    `- Importierte Gewichtungszeilen: **${report.weightCount}**`,
    "",
    "## Hinweis zur Quelle",
    "",
    "Hauptschwerpunkte werden ausschließlich aus dem Feld `Hauptschwerpunkte`",
    "gelesen. Der separate, von gviz ohne Zeilenumbrüche ausgelieferte Block",
    "`Top 5 Schwerpunktbereiche` wird nicht als Ersatz verwendet, weil seine",
    "Einträge ohne Rateentscheidung nicht trennbar sind. Fehlende Werte bleiben",
    "deshalb ausdrücklich als fehlend markiert.",
    "",
    "## Standorte mit fehlenden Angaben",
    "",
    ...(report.missing.length
      ? [
          "| Standort | Fehlend |",
          "|---|---|",
          ...report.missing.map((m) => `| ${m.ihkShortName} | ${m.missing.join(", ")} |`),
        ]
      : ["Keine fehlenden Angaben."]),
    "",
    "## Nicht interpretierbare Tabellenstrukturen",
    "",
    ...(report.unparseable.length
      ? report.unparseable.flatMap((u) => [
          `### ${u.ihkShortName}`,
          "",
          ...u.warnings.map((w) => `- ${w}`),
          "",
        ])
      : ["Keine."]),
    "",
    "## Tabellen ohne Datenzeilen",
    "",
    ...(report.emptyTables.length
      ? report.emptyTables.flatMap((u) => [
          `### ${u.ihkShortName}`,
          "",
          ...u.warnings.map((w) => `- ${w}`),
          "",
        ])
      : ["Keine."]),
    "",
  ];
  return lines.join("\n");
}
