import { describe, it, expect } from "vitest";
import {
  extractExamFocus,
  isCitySheet,
  locationShortNamesForSheet,
  parseRiskLevel,
  parseWeightLevel,
  RISK_LABELS,
  riskLabel,
} from "../src/lib/exam-focus";
import type { SheetJson } from "../src/lib/types";

const S = "IHK Aachen";

function sheet(rows: unknown[][]): SheetJson {
  return { sheetName: S, gid: "0", rows } as SheetJson;
}

const header = ["", "Hauptschwerpunkte", "RdöSuO, BGB, StGB/StPO"];

describe("extractExamFocus — header-driven parsing", () => {
  it("reads main focus, all topics, reasons, weights and trends at arbitrary row positions", () => {
    const data = extractExamFocus(
      sheet([
        ["", "Allgemein", "x"],
        header,
        ["Themengebiet", "Risiko", "Begründung"],
        ["RdöSuO", "🟠 3", "Öffentlich/privat + Gewaltenteilung"],
        ["GewO / BewachV", "🟠 3", "Voraussetzungen, Tätigkeiten"],
        ["Datenschutz", "🟡 2", "Grundwissen ausreichend"],
        ["BGB", "🟠 3", "Besitz, Selbsthilfe, Besitzdiener"],
        ["Straf- & Verfahrensrecht", "🟠 3", "Notwehr solide, aber nicht extrem tief"],
        ["DGUV", "🟠 3", "V1 + V23 erwartet"],
        ["UmM", "🟡 2", "Aggression/Frustration"],
        ["UmW", "🟡 2", "Verbotene Waffen Grundwissen"],
        ["Sicherheitstechnik", "🟡 2", "Nur Basis"],
        ["Bereich", "Gewichtung", "TRENDENTWICKLUNG"],
        ["Strafrecht", "🔴🔴🔴🔴", "Starker Fokus auf saubere Definitionen."],
        ["BGB / Hausrecht", "🔴🔴🔴", "Notwehr + Jedermannsrechte fast immer vertreten."],
        ["GewO", "🔴🔴", "Psychologische Begriffe werden gezielt abgefragt."],
        ["DGUV", "🔴🔴", "Wenig Techniklastig."],
        ["Umgang mit Menschen", "🔴🔴", "Mehr Wert auf juristische Struktur als auf Modelle."],
        ["Sicherheitstechnik", "🔴", null],
      ]),
    );

    expect(data.mainFocusRaw).toBe("RdöSuO, BGB, StGB/StPO");
    expect(data.mainFocusItems).toEqual(["RdöSuO", "BGB", "StGB/StPO"]);
    expect(data.topics).toHaveLength(9);
    expect(data.topics[0]).toMatchObject({
      name: "RdöSuO",
      riskLevel: 3,
      riskRaw: "🟠 3",
      reason: "Öffentlich/privat + Gewaltenteilung",
      sortOrder: 1,
      sourceRowNumber: 4,
    });
    expect(data.topics[8].name).toBe("Sicherheitstechnik");
    expect(data.weights).toHaveLength(6);
    expect(data.weights[0]).toMatchObject({
      area: "Strafrecht",
      metric: "Gewichtung",
      weightRaw: "🔴🔴🔴🔴",
      weightLevel: 4,
      trend: "Starker Fokus auf saubere Definitionen.",
      sortOrder: 1,
      sourceRowNumber: 14,
    });
    expect(data.weights[5].weightLevel).toBe(1);
    expect(data.weights[5].trend).toBeNull();
    expect(data.warnings).toEqual([]);
  });

  it("supports every risk stage 1..5 with the matching text label", () => {
    const data = extractExamFocus(
      sheet([
        ["Themengebiet", "Risiko", "Begründung"],
        ["A", "🟢 1", null],
        ["B", "🟡 2", null],
        ["C", "🟠 3", null],
        ["D", "🔴 4", null],
        ["E", "🔴🔴 5", null],
      ]),
    );
    expect(data.topics.map((t) => t.riskLevel)).toEqual([1, 2, 3, 4, 5]);
    expect(data.topics.map((t) => riskLabel(t.riskLevel))).toEqual([
      "Sehr gering",
      "Gering",
      "Mittel",
      "Hoch",
      "Sehr hoch",
    ]);
    expect(RISK_LABELS[5]).toBe("Sehr hoch");
  });

  it("accepts the Wahrscheinlichkeit header and keeps the metric separate from risk", () => {
    const data = extractExamFocus(
      sheet([
        ["Bereich", "Wahrscheinlichkeit", "TRENDENTWICKLUNG"],
        ["Strafrecht", "🔴🔴🔴", "steigend"],
        ["BGB", "🔴", "gleichbleibend"],
      ]),
    );
    expect(data.weights).toHaveLength(2);
    expect(data.weights[0].metric).toBe("Wahrscheinlichkeit");
    expect(data.weights[0].weightLevel).toBe(3);
    expect(data.weights[0].trend).toBe("steigend");
    expect(data.topics).toEqual([]);
  });

  it("ignores a repeated header row with the legend in column D", () => {
    const data = extractExamFocus(
      sheet([
        ["Themengebiet", "Risiko", "Begründung"],
        ["A", "🟠 3", "a"],
        ["Themengebiet", "Risiko", "Risikostufe 1 = sehr gering ..."],
        ["B", "🟡 2", "b"],
        ["Bereich", "Gewichtung", "TRENDENTWICKLUNG"],
        ["C", "🔴", "c"],
      ]),
    );
    expect(data.topics.map((t) => t.name)).toEqual(["A", "B"]);
    expect(data.weights.map((w) => w.area)).toEqual(["C"]);
    expect(data.topics.map((t) => t.sourceRowNumber)).toEqual([2, 4]);
  });

  it("stops each table at the next section and at blank rows", () => {
    const data = extractExamFocus(
      sheet([
        ["Themengebiet", "Risiko", "Begründung"],
        ["A", "🟠 3", "a"],
        [null, null, null],
        ["Nicht mehr Teil der Tabelle", "🟠 3", "x"],
        ["Bereich", "Gewichtung", "Trend"],
        ["B", "🔴🔴", "b"],
        [null, null, null],
        ["Nicht mehr Teil der Tabelle", "🔴", "x"],
      ]),
    );
    expect(data.topics.map((t) => t.name)).toEqual(["A"]);
    expect(data.weights.map((w) => w.area)).toEqual(["B"]);
  });

  it("keeps a topic row whose reason is absent", () => {
    const data = extractExamFocus(
      sheet([
        ["Themengebiet", "Risiko", "Begründung"],
        ["A", "🟡 2", null],
      ]),
    );
    expect(data.topics[0]).toMatchObject({ name: "A", riskLevel: 2, reason: null });
  });

  it("reports missing tables instead of inventing values", () => {
    const data = extractExamFocus(sheet([["", "Hauptschwerpunkte", "Nur ein Schwerpunkt"]]));
    expect(data.mainFocusItems).toEqual(["Nur ein Schwerpunkt"]);
    expect(data.topics).toEqual([]);
    expect(data.weights).toEqual([]);
    expect(data.warnings).toEqual([
      "Keine Themengebiet-Tabelle gefunden.",
      "Keine Gewichtungstabelle gefunden.",
    ]);
  });

  it("reports header-only tables as empty, not as imported content", () => {
    const data = extractExamFocus(
      sheet([
        ["Themengebiet", "Risiko", "Begründung"],
        ["Bereich", "Gewichtung", "Trend"],
      ]),
    );
    expect(data.topics).toEqual([]);
    expect(data.weights).toEqual([]);
    expect(data.warnings).toEqual([
      "Themengebiet-Tabelle ohne Datenzeilen.",
      "Gewichtungstabelle ohne Datenzeilen.",
      "Keine Prüfungsschwerpunkte in der Quelle gefunden.",
    ]);
  });

  it("warns about an unreadable risk or weight cell but keeps the row", () => {
    const data = extractExamFocus(
      sheet([
        ["Themengebiet", "Risiko", "Begründung"],
        ["A", "unklar", "a"],
        ["Bereich", "Gewichtung", "Trend"],
        ["B", "?", "b"],
      ]),
    );
    expect(data.topics[0]).toMatchObject({ name: "A", riskLevel: null, riskRaw: "unklar" });
    expect(data.weights[0]).toMatchObject({ area: "B", weightLevel: null, weightRaw: "?" });
    expect(data.warnings).toHaveLength(2);
    expect(data.warnings.join(" ")).toContain("nicht interpretierbar");
  });

  it("does not split the flattened Top-5 block into guessed focus items", () => {
    const data = extractExamFocus(
      sheet([
        ["", "Wahrscheinliche Schwerpunktbereiche", "Umgang mit Menschen Notwehr & Festnahme"],
        ["", "Hauptschwerpunkte", "RdöSuO, BGB"],
      ]),
    );
    expect(data.mainFocusItems).toEqual(["RdöSuO", "BGB"]);
  });
});

describe("risk/weight parsing", () => {
  it("parses the numeric stage from emoji cells and rejects out-of-range values", () => {
    expect(parseRiskLevel("🟢 1")).toBe(1);
    expect(parseRiskLevel("🔴🔴 5")).toBe(5);
    expect(parseRiskLevel("🟠 3")).toBe(3);
    expect(parseRiskLevel("0")).toBeNull();
    expect(parseRiskLevel("6")).toBeNull();
    expect(parseRiskLevel(null)).toBeNull();
  });

  it("uses the actual marker count for qualitative weights", () => {
    expect(parseWeightLevel("🔴")).toBe(1);
    expect(parseWeightLevel("🔴🔴")).toBe(2);
    expect(parseWeightLevel("🔴🔴🔴")).toBe(3);
    expect(parseWeightLevel("🔴🔴🔴🔴")).toBe(4);
    expect(parseWeightLevel("🔴🔴🔴🔴🔴")).toBe(5);
    expect(parseWeightLevel("🔴🔴🔴🔴🔴🔴")).toBe(5);
    expect(parseWeightLevel(null)).toBeNull();
  });
});

describe("sheet/location mapping", () => {
  it("maps aliases explicitly and never guesses", () => {
    expect(locationShortNamesForSheet("Lahn-Dill")).toEqual(["Lahn-Dill", "Wetzlar"]);
    expect(locationShortNamesForSheet("Ludwigshafen")).toEqual(["Pfalz(Ludwigshafen)"]);
    expect(locationShortNamesForSheet("VSW_Mainz")).toEqual(["VSW Mainz"]);
    expect(locationShortNamesForSheet("Aachen")).toEqual(["Aachen"]);
  });

  it("excludes the overview and the other master sheets", () => {
    expect(isCitySheet("Aachen")).toBe(true);
    expect(isCitySheet("Übersicht")).toBe(false);
    expect(isCitySheet("Master_Fragen_Muendlich")).toBe(false);
    expect(isCitySheet("Master_TOP_Fallbeispiele")).toBe(false);
    expect(isCitySheet("Häufige_Fehler")).toBe(false);
  });
});
