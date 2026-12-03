// Persist parsed exam-focus data for every IHK location of one import run.
// The mapping is explicit (see locationShortNamesForSheet), so a city sheet can
// never be attached to the wrong IHK. Re-running for the same run replaces the
// location's focus rows instead of adding duplicates.

import type { PrismaClient } from "@prisma/client";
import type { SheetJson } from "../lib/types";
import {
  extractExamFocus,
  isCitySheet,
  locationShortNamesForSheet,
  type ExamFocusData,
} from "../lib/exam-focus";

export interface ExamFocusPersistResult {
  locations: number;
  topics: number;
  weights: number;
  warnings: number;
}

export async function persistExamFocus(
  db: PrismaClient,
  runId: string,
  sheets: SheetJson[],
): Promise<ExamFocusPersistResult> {
  const focusByLocationName = new Map<string, { sheetName: string; data: ExamFocusData }>();
  for (const sheet of sheets) {
    if (!isCitySheet(sheet.sheetName)) continue;
    const data = extractExamFocus(sheet);
    for (const locationName of locationShortNamesForSheet(sheet.sheetName)) {
      focusByLocationName.set(locationName, { sheetName: sheet.sheetName, data });
    }
  }

  const locations = await db.ihkLocation.findMany({
    where: { importRunId: runId },
    select: { id: true, ihkShortName: true },
  });

  let topics = 0;
  let weights = 0;
  let warningCount = 0;

  for (const location of locations) {
    const match = focusByLocationName.get(location.ihkShortName);
    const data: ExamFocusData = match?.data ?? {
      mainFocusRaw: null,
      mainFocusItems: [],
      mainFocusRowNumber: null,
      topics: [],
      weights: [],
      warnings: ["Kein Tabellenblatt für diesen Standort gefunden."],
    };
    warningCount += data.warnings.length;

    // A run is normally fresh, but replacing makes a repeated persist call safe.
    const existing = await db.ihkExamFocus.findUnique({
      where: { ihkLocationId: location.id },
      select: { id: true },
    });
    if (existing) await db.ihkExamFocus.delete({ where: { id: existing.id } });

    await db.ihkExamFocus.create({
      data: {
        ihkLocationId: location.id,
        mainFocusRaw: data.mainFocusRaw,
        mainFocusItemsJson: JSON.stringify(data.mainFocusItems),
        sourceSheetName: match?.sheetName ?? null,
        sourceRowNumber: data.mainFocusRowNumber,
        parseWarnings: data.warnings.length ? JSON.stringify(data.warnings) : null,
        topics: {
          create: data.topics.map((topic) => ({
            name: topic.name,
            riskLevel: topic.riskLevel,
            riskRaw: topic.riskRaw,
            reason: topic.reason,
            sortOrder: topic.sortOrder,
            sourceRowNumber: topic.sourceRowNumber,
          })),
        },
        weights: {
          create: data.weights.map((weight) => ({
            area: weight.area,
            metric: weight.metric,
            weightRaw: weight.weightRaw,
            weightLevel: weight.weightLevel,
            trend: weight.trend,
            sortOrder: weight.sortOrder,
            sourceRowNumber: weight.sourceRowNumber,
          })),
        },
      },
    });

    topics += data.topics.length;
    weights += data.weights.length;
  }

  return { locations: locations.length, topics, weights, warnings: warningCount };
}
