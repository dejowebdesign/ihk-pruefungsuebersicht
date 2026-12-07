// Phase 19 — weighted PERCENTAGE scoring with integer theme units.
//
// Weight model: 3 core themes x 2 units + 6 other themes x 1 unit = 12 units
// = 100 %. A theme's weight is independent of how many questions it asked.

import { describe, expect, it } from "vitest";
import {
  scoreExam,
  questionFactor,
  passResult,
  ORAL_PASS_PERCENT,
  scoreExamLegacy,
  weightPercentForVersion,
  type Rating,
} from "../src/oral/scoring";
import {
  ORAL_THEMES,
  ORAL_TOTAL_WEIGHT_UNITS,
  ORAL_CORE_THEME_NAMES,
} from "../src/oral/themes";

const BGB = "Buergerliches Gesetzbuch / Jedermannsrechte";
const STGB = "Straf- und Verfahrensrecht";
const UMM = "Umgang mit Menschen / Deeskalation";
const GEW = "Gewerberecht";
const RD = "Recht der oeffentlichen Sicherheit und Ordnung";
const DS = "Datenschutzrecht";
const UVV = "Unfallverhuetungsvorschriften";
const WAF = "Umgang mit Waffen";
const SST = "Grundlagen der Sicherheitstechnik";

const W: Record<string, number> = {
  [BGB]: 2,
  [STGB]: 2,
  [UMM]: 2,
  [GEW]: 1,
  [RD]: 1,
  [DS]: 1,
  [UVV]: 1,
  [WAF]: 1,
  [SST]: 1,
};

/** One exam: the fixed 15-question distribution. */
function items(ratingOf: (theme: string, index: number) => Rating | null) {
  const out: Array<{ themeName: string; weight: number; rating: Rating | null }> = [];
  for (const t of ORAL_THEMES) {
    for (let i = 0; i < t.questionsPerExam; i++) {
      out.push({ themeName: t.name, weight: W[t.name], rating: ratingOf(t.name, i) });
    }
  }
  return out;
}

const all = (r: Rating | null) => () => r;
/** Only `theme` correct, everything else wrong. */
const only = (theme: string) => (t: string) => (t === theme ? "richtig" : "falsch");

describe("weight configuration", () => {
  it("has exactly 9 themes", () => {
    expect(ORAL_THEMES).toHaveLength(9);
  });

  it("sums to exactly 12 units (= 100 %)", () => {
    expect(ORAL_TOTAL_WEIGHT_UNITS).toBe(12);
  });

  it("uses 2 units for the three core themes and 1 for the other six", () => {
    expect(Object.fromEntries(ORAL_THEMES.map((t) => [t.name, t.weight]))).toEqual(W);
    expect(ORAL_THEMES.filter((t) => t.weight === 2).map((t) => t.name)).toEqual([
      ...ORAL_CORE_THEME_NAMES,
    ]);
    expect(ORAL_THEMES.filter((t) => t.weight === 1)).toHaveLength(6);
  });

  it("has no duplicate theme name or orderKey", () => {
    expect(new Set(ORAL_THEMES.map((t) => t.name)).size).toBe(9);
    expect(new Set(ORAL_THEMES.map((t) => t.orderKey)).size).toBe(9);
  });

  it("uses the fixed 2/2/2/2/2/1/1/1/2 question distribution", () => {
    expect(ORAL_THEMES.map((t) => [t.name, t.questionsPerExam])).toEqual([
      [BGB, 2],
      [STGB, 2],
      [UMM, 2],
      [GEW, 2],
      [RD, 2],
      [DS, 1],
      [UVV, 1],
      [WAF, 1],
      [SST, 2],
    ]);
  });
});

describe("rating factors (100 / 50 / 0 %)", () => {
  it("maps the three levels to 1 / 0.5 / 0", () => {
    expect(questionFactor("richtig")).toBe(1);
    expect(questionFactor("teilweise richtig")).toBe(0.5);
    expect(questionFactor("falsch")).toBe(0);
  });

  it("treats an unanswered question as wrong", () => {
    expect(questionFactor(null)).toBe(0);
    expect(questionFactor(undefined)).toBe(0);
  });
});

describe("all questions correct", () => {
  it("is exactly 100 %", () => {
    expect(scoreExam(items(all("richtig")), { totalUnits: 12 }).percent).toBe(100);
  });
  it("passes", () => {
    expect(scoreExam(items(all("richtig")), { totalUnits: 12 }).result).toBe("Bestanden");
  });
});

describe("only one theme fully correct", () => {
  it.each([
    [BGB, 2],
    [STGB, 2],
    [UMM, 2],
    [GEW, 1],
    [RD, 1],
    [DS, 1],
    [UVV, 1],
    [WAF, 1],
    [SST, 1],
  ])("only %s correct = its unit share", (theme, units) => {
    const percent = scoreExam(items(only(theme)), { totalUnits: 12 }).percent;
    expect(percent).toBeCloseTo((units / 12) * 100, 10);
  });

  it("a core theme is exactly 16.67 %", () => {
    expect(scoreExam(items(only(BGB)), { totalUnits: 12 }).percent).toBeCloseTo(16.67, 2);
  });

  it("a single-weight theme is exactly 8.33 %", () => {
    expect(scoreExam(items(only(DS)), { totalUnits: 12 }).percent).toBeCloseTo(8.33, 2);
  });
});

describe("partial results in a 2-question theme", () => {
  it("1 of 2 correct in BGB = half the theme weight (8.33 %)", () => {
    const s = scoreExam(
      items((t, i) => (t === BGB ? (i === 0 ? "richtig" : "falsch") : "falsch")),
      { totalUnits: 12 },
    );
    expect(s.percent).toBeCloseTo((1 / 12) * 100, 10);
  });

  it("1 correct + 1 teilweise richtig in BGB = 12.5 %", () => {
    const s = scoreExam(
      items((t, i) => (t === BGB ? (i === 0 ? "richtig" : "teilweise richtig") : "falsch")),
      { totalUnits: 12 },
    );
    expect(s.percent).toBe(12.5);
  });

  it("both teilweise richtig in BGB = 8.33 %", () => {
    const s = scoreExam(
      items((t) => (t === BGB ? "teilweise richtig" : "falsch")),
      { totalUnits: 12 },
    );
    expect(s.percent).toBeCloseTo((1 / 12) * 100, 10);
  });

  it("Gewerberecht with 2 questions keeps its single weight (8.33 %)", () => {
    const s = scoreExam(
      items((t) => (t === GEW ? "richtig" : "falsch")),
      { totalUnits: 12 },
    );
    expect(s.percent).toBeCloseTo((1 / 12) * 100, 10);
  });
});

describe("a theme asked twice keeps the same weight as when asked once", () => {
  it("Datenschutz with 2 questions, both correct = 8.33 % (not 16.67 %)", () => {
    const base = items(all("falsch"));
    base.push({ themeName: DS, weight: W[DS], rating: "richtig" });
    const s = scoreExam(
      base.map((b) => (b.themeName === DS ? { ...b, rating: "richtig" } : b)),
      { totalUnits: 12 },
    );
    expect(s.percent).toBeCloseTo((1 / 12) * 100, 10);
  });

  it("Datenschutz with 2 questions, 1 of 2 correct = 4.17 %", () => {
    const base = items(all("falsch"));
    base.push({ themeName: DS, weight: W[DS], rating: "richtig" });
    let first = true;
    const s = scoreExam(
      base.map((b) => {
        if (b.themeName !== DS) return b;
        if (first) {
          first = false;
          return { ...b, rating: "richtig" };
        }
        return { ...b, rating: "falsch" };
      }),
      { totalUnits: 12 },
    );
    expect(s.percent).toBeCloseTo((0.5 / 12) * 100, 10);
  });
});

describe("breakdown", () => {
  it("reports one entry per asked theme with percent and contribution", () => {
    const s = scoreExam(items(all("richtig")), { totalUnits: 12 });
    expect(s.themes).toHaveLength(9);
    for (const t of s.themes) {
      expect(t.percent).toBe(100);
      expect(t.contribution).toBeCloseTo(t.weight, 10);
    }
    // Display weights sum to 100 % (allowing IEEE-754 representation).
    expect(s.themes.reduce((a, b) => a + b.weight, 0)).toBeCloseTo(100, 10);
  });

  it("shows 16.67 % weight for a core theme and 8.33 % for the others", () => {
    const s = scoreExam(items(all("falsch")), { totalUnits: 12 });
    for (const t of s.themes) {
      const expected = (W[t.themeName] / 12) * 100;
      expect(t.weight).toBeCloseTo(expected, 10);
    }
  });
});

describe("pass mark", () => {
  it("is 50 %", () => {
    expect(ORAL_PASS_PERCENT).toBe(50);
    expect(passResult(50)).toBe("Bestanden");
    expect(passResult(49.99)).toBe("Nicht bestanden");
  });

  it("all teilweise richtig is exactly 50 % and passes", () => {
    const s = scoreExam(items(all("teilweise richtig")), { totalUnits: 12 });
    expect(s.percent).toBe(50);
    expect(s.result).toBe("Bestanden");
  });
});

describe("scoringVersion 2 stays backward compatible", () => {
  it("defaults to percentage weights (sum 100) and keeps the old maths", () => {
    const oldWeights: Record<string, number> = {
      [BGB]: 18,
      [STGB]: 18,
      [UMM]: 18,
      [RD]: 10,
      [DS]: 9,
      [UVV]: 9,
      [WAF]: 9,
      [SST]: 9,
    };
    const oldItems = [
      { themeName: BGB, weight: 18, rating: "richtig" as Rating },
      { themeName: STGB, weight: 18, rating: "richtig" as Rating },
      { themeName: UMM, weight: 18, rating: "richtig" as Rating },
      { themeName: RD, weight: 10, rating: "richtig" as Rating },
      { themeName: DS, weight: 9, rating: "richtig" as Rating },
      { themeName: UVV, weight: 9, rating: "richtig" as Rating },
      { themeName: WAF, weight: 9, rating: "richtig" as Rating },
      { themeName: SST, weight: 9, rating: "richtig" as Rating },
    ];
    expect(oldItems.reduce((a, b) => a + b.weight, 0)).toBe(100);
    expect(scoreExam(oldItems).percent).toBe(100);
    expect(scoreExam([{ themeName: BGB, weight: 18, rating: "richtig" }]).percent).toBe(18);
    // Explicit 100 keeps the default behaviour.
    expect(scoreExam(oldItems, { totalUnits: 100 }).percent).toBe(100);
    expect(oldWeights[BGB]).toBe(18);
  });
});

describe("weightPercentForVersion", () => {
  it("converts units for version 3 and leaves older weights unchanged", () => {
    expect(weightPercentForVersion(2, 3)).toBeCloseTo((2 / 12) * 100, 10);
    expect(weightPercentForVersion(1, 3)).toBeCloseTo((1 / 12) * 100, 10);
    expect(weightPercentForVersion(18, 2)).toBe(18);
    expect(weightPercentForVersion(12, 1)).toBe(12);
  });
});

describe("legacy points scorer (scoringVersion 1)", () => {
  it("keeps the Excel parity: richtig full, teilweise half, falsch zero", () => {
    const items = [
      { weight: 8, rating: "richtig" as Rating },
      { weight: 12, rating: "teilweise richtig" as Rating },
      { weight: 16, rating: "falsch" as Rating },
    ];
    const s = scoreExamLegacy(items);
    expect(s.totalPoints).toBe(14);
    expect(s.percent).toBe(14);
    expect(s.result).toBe("Nicht bestanden");
  });

  it("passes at 50 of 100 points", () => {
    const s = scoreExamLegacy([
      { weight: 50, rating: "richtig" as Rating },
    ]);
    expect(s.result).toBe("Bestanden");
  });
});
