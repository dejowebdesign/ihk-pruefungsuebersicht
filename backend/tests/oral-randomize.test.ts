// Phase 19 — exam composition: exactly 15 questions, 9 themes,
// fixed distribution (2/2/2/2/2/1/1/1/2), no rotating extra question.

import { describe, expect, it } from "vitest";
import { drawExam, groupByTheme, mulberry32, type PoolQuestion } from "../src/oral/randomize";
import {
  ORAL_THEMES,
  ORAL_CORE_THEME_NAMES,
  ORAL_SINGLE_QUESTION_THEME_NAMES,
  ORAL_QUESTIONS_PER_EXAM,
} from "../src/oral/themes";

/** A pool with `n` questions per theme (unique ids). */
function makePool(n = 6): PoolQuestion[] {
  const out: PoolQuestion[] = [];
  for (const t of ORAL_THEMES) {
    for (let i = 0; i < n; i++) {
      out.push({ id: `${t.name}#${i}`, excelId: `${t.orderKey}-${i}`, themeName: t.name });
    }
  }
  return out;
}

const pool = makePool(6);
const perTheme = groupByTheme(pool);

describe("exam composition", () => {
  it("always yields exactly 15 questions", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const slots = drawExam(mulberry32(seed), perTheme);
      expect(slots).toHaveLength(ORAL_QUESTIONS_PER_EXAM);
      expect(slots).toHaveLength(15);
    }
  });

  it("draws exactly the configured number of questions from every theme", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const slots = drawExam(mulberry32(seed), perTheme);
      for (const theme of ORAL_THEMES) {
        expect(slots.filter((s) => s.themeName === theme.name)).toHaveLength(
          theme.questionsPerExam,
        );
      }
    }
  });

  it("uses the required 2/2/2/2/2/1/1/1/2 distribution", () => {
    const slots = drawExam(mulberry32(3), perTheme);
    const counts = new Map<string, number>();
    for (const s of slots) counts.set(s.themeName, (counts.get(s.themeName) ?? 0) + 1);
    expect(ORAL_THEMES.map((t) => [t.name, counts.get(t.name)])).toEqual([
      ["Buergerliches Gesetzbuch / Jedermannsrechte", 2],
      ["Straf- und Verfahrensrecht", 2],
      ["Umgang mit Menschen / Deeskalation", 2],
      ["Gewerberecht", 2],
      ["Recht der oeffentlichen Sicherheit und Ordnung", 2],
      ["Datenschutzrecht", 1],
      ["Unfallverhuetungsvorschriften", 1],
      ["Umgang mit Waffen", 1],
      ["Grundlagen der Sicherheitstechnik", 2],
    ]);
  });

  it("never exceeds 2 questions for any theme", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const slots = drawExam(mulberry32(seed), perTheme);
      const counts = new Map<string, number>();
      for (const s of slots) counts.set(s.themeName, (counts.get(s.themeName) ?? 0) + 1);
      for (const [, c] of counts) expect(c).toBeLessThanOrEqual(2);
    }
  });

  it("never contains a duplicate question", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const slots = drawExam(mulberry32(seed), perTheme);
      expect(new Set(slots.map((s) => s.questionId)).size).toBe(slots.length);
    }
  });

  it("covers all 9 themes", () => {
    const slots = drawExam(mulberry32(3), perTheme);
    expect(new Set(slots.map((s) => s.themeName)).size).toBe(9);
  });

  it("numbers the slots 1..15 in order", () => {
    const slots = drawExam(mulberry32(11), perTheme);
    expect(slots.map((s) => s.orderKey)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    ]);
  });

  it("only uses questions that exist in the pool", () => {
    const ids = new Set(pool.map((q) => q.id));
    const slots = drawExam(mulberry32(5), perTheme);
    for (const s of slots) expect(ids.has(s.questionId)).toBe(true);
  });

  it("snapshots the THEME weight, not a per-question share", () => {
    const slots = drawExam(mulberry32(9), perTheme);
    for (const s of slots) {
      const def = ORAL_THEMES.find((t) => t.name === s.themeName)!;
      expect(s.weight).toBe(def.weight);
    }
  });

  it("gives the three core themes 2 units and all other themes 1 unit", () => {
    const slots = drawExam(mulberry32(9), perTheme);
    for (const s of slots) {
      const expected = (ORAL_CORE_THEME_NAMES as readonly string[]).includes(s.themeName) ? 2 : 1;
      expect(s.weight).toBe(expected);
    }
    for (const name of ORAL_SINGLE_QUESTION_THEME_NAMES) {
      expect(slots.find((s) => s.themeName === name)!.weight).toBe(1);
    }
  });

  it("has no rotating extra question: repeated draws keep the same shape", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const slots = drawExam(mulberry32(seed), perTheme);
      const counts = new Map<string, number>();
      for (const s of slots) counts.set(s.themeName, (counts.get(s.themeName) ?? 0) + 1);
      expect([...counts.values()].sort()).toEqual([1, 1, 1, 2, 2, 2, 2, 2, 2]);
    }
  });
});

describe("insufficient pool fails loudly (never a wrong exam)", () => {
  it("throws when a theme has no questions", () => {
    const missing = new Map(perTheme);
    missing.delete(ORAL_THEMES[0].name);
    expect(() => drawExam(mulberry32(1), missing)).toThrow(/no questions available/);
  });

  it("throws when a 2-question theme has only one question", () => {
    const thin = new Map<string, PoolQuestion[]>();
    for (const t of ORAL_THEMES) {
      const n = t.questionsPerExam === 2 ? 1 : t.questionsPerExam;
      thin.set(
        t.name,
        Array.from({ length: n }, (_, i) => ({
          id: `${t.name}#${i}`,
          excelId: "x",
          themeName: t.name,
        })),
      );
    }
    expect(() => drawExam(mulberry32(1), thin)).toThrow(/no more unused questions/);
  });

  it("never substitutes a question from another theme", () => {
    const thin = new Map<string, PoolQuestion[]>();
    for (const t of ORAL_THEMES) {
      thin.set(
        t.name,
        Array.from({ length: t.questionsPerExam }, (_, i) => ({
          id: `${t.name}#${i}`,
          excelId: "x",
          themeName: t.name,
        })),
      );
    }
    // Exactly enough everywhere: every slot must come from its own theme.
    const slots = drawExam(mulberry32(1), thin);
    for (const s of slots) expect(s.questionId.startsWith(`${s.themeName}#`)).toBe(true);
  });
});

describe("avoidIds", () => {
  it("prefers unused questions but still fills all 15 slots", () => {
    const avoid = new Set(pool.slice(0, 20).map((q) => q.id));
    const slots = drawExam(mulberry32(2), perTheme, avoid);
    expect(slots).toHaveLength(15);
    expect(new Set(slots.map((s) => s.questionId)).size).toBe(15);
  });
});
