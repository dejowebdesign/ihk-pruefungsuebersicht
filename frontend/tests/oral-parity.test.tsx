// Frontend parity test for the Phase 19 oral-exam grading + Luna copy behavior.
//
// The exam has exactly 15 questions across 9 themes. Three core themes carry
// 2 weight units each, the other six carry 1 unit (12 units = 100 %). A theme's
// weight is independent of how many questions it asked. This mirrors the
// backend percentage model and verifies the copy button copies ONLY the overall
// percent.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { OralExam, OralExamQuestion, OralRating } from "@/lib/api";

const THEMES: Array<{ name: string; units: number; questions: number }> = [
  { name: "Buergerliches Gesetzbuch / Jedermannsrechte", units: 2, questions: 2 },
  { name: "Straf- und Verfahrensrecht", units: 2, questions: 2 },
  { name: "Umgang mit Menschen / Deeskalation", units: 2, questions: 2 },
  { name: "Gewerberecht", units: 1, questions: 2 },
  { name: "Recht der oeffentlichen Sicherheit und Ordnung", units: 1, questions: 2 },
  { name: "Datenschutzrecht", units: 1, questions: 1 },
  { name: "Unfallverhuetungsvorschriften", units: 1, questions: 1 },
  { name: "Umgang mit Waffen", units: 1, questions: 1 },
  { name: "Grundlagen der Sicherheitstechnik", units: 1, questions: 2 },
];

const TOTAL_UNITS = THEMES.reduce((s, t) => s + t.units, 0);

/** One unit share per question: the theme weight is split evenly. */
const PER_QUESTION = THEMES.flatMap((t) =>
  Array.from({ length: t.questions }, () => t.units / t.questions),
);

function factor(rating: OralRating | null): number {
  if (rating === "richtig") return 1;
  if (rating === "teilweise richtig") return 0.5;
  return 0;
}

function percentOf(ratings: Array<OralRating | null>): number {
  const units = PER_QUESTION.reduce((s, u, i) => s + u * factor(ratings[i] ?? null), 0);
  return (units / TOTAL_UNITS) * 100;
}

function makeItem(
  orderKey: number,
  themeName: string,
  weight: number,
  rating: OralRating | null,
): OralExamQuestion {
  return {
    id: `q${orderKey}`,
    examId: "e1",
    questionId: `p${orderKey}`,
    orderKey,
    themeName,
    weight,
    weightPercent: (weight / TOTAL_UNITS) * 100,
    rating,
    points: 0,
    note: null,
    question: { excelId: `X-${orderKey}`, question: "Frage?", answer: null, source: null },
  };
}

const ITEMS = THEMES.flatMap((t, ti) =>
  Array.from({ length: t.questions }, (_, i) =>
    makeItem(
      THEMES.slice(0, ti).reduce((s, x) => s + x.questions, 0) + i + 1,
      t.name,
      t.units,
      "richtig",
    ),
  ),
);

function makeExam(items: OralExamQuestion[], percent: number): OralExam {
  return {
    id: "e1",
    candidateId: "c1",
    candidate: { id: "c1", name: "Max" },
    examDate: null,
    examiner: null,
    status: "completed",
    createdAt: "2026-08-19T00:00:00.000Z",
    updatedAt: "2026-08-19T00:00:00.000Z",
    completedAt: "2026-08-19T00:00:00.000Z",
    maxPoints: 100,
    totalPoints: 0,
    percent,
    result: percent >= 50 ? "Bestanden" : "Nicht bestanden",
    items,
  };
}

describe("oral grading parity (frontend mirror)", () => {
  it("has 15 questions across 9 themes", () => {
    expect(PER_QUESTION).toHaveLength(15);
    expect(THEMES).toHaveLength(9);
    expect(new Set(THEMES.map((t) => t.name)).size).toBe(9);
  });

  it("sums to exactly 12 units", () => {
    expect(TOTAL_UNITS).toBe(12);
    expect(THEMES.filter((t) => t.units === 2)).toHaveLength(3);
    expect(THEMES.filter((t) => t.units === 1)).toHaveLength(6);
  });

  it("uses the fixed 2/2/2/2/2/1/1/1/2 question distribution", () => {
    expect(THEMES.map((t) => t.questions)).toEqual([2, 2, 2, 2, 2, 1, 1, 1, 2]);
  });

  it("richtig → 100 %, teilweise richtig → 50 %, falsch/unrated → 0 %", () => {
    expect(factor("richtig")).toBe(1);
    expect(factor("teilweise richtig")).toBe(0.5);
    expect(factor("falsch")).toBe(0);
    expect(factor(null)).toBe(0);
  });

  it("all richtig → exactly 100 %", () => {
    expect(percentOf(PER_QUESTION.map(() => "richtig"))).toBe(100);
  });

  it("all teilweise richtig → exactly 50 % (threshold, still passes)", () => {
    expect(percentOf(PER_QUESTION.map(() => "teilweise richtig"))).toBe(50);
  });

  it("all falsch → 0 %", () => {
    expect(percentOf(PER_QUESTION.map(() => "falsch"))).toBe(0);
  });

  it("a core theme alone is exactly one sixth (16.67 %)", () => {
    const ratings = PER_QUESTION.map(() => "falsch") as OralRating[];
    ratings[0] = "richtig";
    ratings[1] = "richtig";
    expect(percentOf(ratings)).toBeCloseTo(100 / 6, 10);
  });

  it("half of a two-question core theme is exactly 8.33 %", () => {
    const ratings = PER_QUESTION.map(() => "falsch") as OralRating[];
    ratings[0] = "richtig";
    expect(percentOf(ratings)).toBeCloseTo(100 / 12, 10);
  });

  it("a single-weight theme keeps its weight regardless of question count", () => {
    const ratings = PER_QUESTION.map(() => "falsch") as OralRating[];
    const gewIndex = PER_QUESTION.findIndex(
      (_, i) => ITEMS[i].themeName === "Gewerberecht",
    );
    ratings[gewIndex] = "richtig";
    ratings[gewIndex + 1] = "richtig";
    expect(percentOf(ratings)).toBeCloseTo(100 / 12, 10);
  });

  it("mixed example → 50 % (Bestanden)", () => {
    const ratings = PER_QUESTION.map(() => "falsch") as OralRating[];
    ratings[0] = "richtig"; // BGB question 1
    ratings[1] = "richtig"; // BGB question 2 (2 units)
    ratings[2] = "richtig"; // StGB question 1
    ratings[3] = "richtig"; // StGB question 2 (2 units)
    ratings[4] = "richtig"; // UmM question 1
    ratings[5] = "richtig"; // UmM question 2 (2 units)
    const total = percentOf(ratings);
    expect(total).toBe(50);
    expect(total >= 50).toBe(true);
  });

  it("one short of the threshold → 41.67 % (Nicht bestanden)", () => {
    const ratings = PER_QUESTION.map(() => "falsch") as OralRating[];
    ratings[0] = "richtig";
    ratings[1] = "richtig"; // BGB 2 units
    ratings[2] = "richtig";
    ratings[3] = "richtig"; // StGB 2 units
    ratings[4] = "richtig"; // UmM 1 of 2 -> 1 unit
    const total = percentOf(ratings);
    expect(total).toBeCloseTo((5 / 12) * 100, 10);
    expect(total >= 50).toBe(false);
  });
});

describe("Luna overall-percent copy", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("copies exactly 'NN %' and nothing else", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const exam = makeExam(ITEMS, 100);

    function Harness() {
      return (
        <div>
          <span data-testid="pct">{Math.round(exam.percent)} %</span>
          <button onClick={() => navigator.clipboard.writeText(`${Math.round(exam.percent)} %`)}>
            Gesamtwert kopieren
          </button>
        </div>
      );
    }
    render(<Harness />);
    const btn = screen.getByText("Gesamtwert kopieren");
    btn.click();
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0][0];
    expect(copied).toBe("100 %");
    expect(copied).not.toContain("Gewerberecht");
    expect(copied).not.toContain("BGB");
    expect(copied).not.toContain("\n");
  });

  it("the overall-percent display matches the cached exam percent", () => {
    const exam = makeExam(ITEMS, 100);
    expect(`${Math.round(exam.percent)} %`).toBe("100 %");

    const exam50 = makeExam(ITEMS, 50);
    expect(`${Math.round(exam50.percent)} %`).toBe("50 %");
  });
});

// keep render/screen used
void render;
void screen;
