// Phase 19 — the oral-exam UI shows PERCENTAGES only, the 9 themes are
// separate and every new exam has exactly 15 questions.
//
// These tests render the REAL page component against a stubbed fetch, so they
// fail if a points value, a "Punkte" label, a point bar or a merged
// Gewerbe/RdOesO theme ever comes back.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import type { OralExam, OralExamQuestion } from "@/lib/api";

vi.mock("next/navigation", () => ({
  usePathname: () => "/muendliche-pruefung/e1",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const CORE = 2 / 12 * 100; // 16.666…
const SINGLE = 1 / 12 * 100; // 8.333…

const THEMES: Array<{ name: string; weight: number; asked: number; percent: number }> = [
  { name: "Buergerliches Gesetzbuch / Jedermannsrechte", weight: CORE, asked: 2, percent: 100 },
  { name: "Straf- und Verfahrensrecht", weight: CORE, asked: 2, percent: 100 },
  { name: "Umgang mit Menschen / Deeskalation", weight: CORE, asked: 2, percent: 100 },
  { name: "Gewerberecht", weight: SINGLE, asked: 2, percent: 50 },
  { name: "Recht der oeffentlichen Sicherheit und Ordnung", weight: SINGLE, asked: 2, percent: 100 },
  { name: "Datenschutzrecht", weight: SINGLE, asked: 1, percent: 100 },
  { name: "Unfallverhuetungsvorschriften", weight: SINGLE, asked: 1, percent: 0 },
  { name: "Umgang mit Waffen", weight: SINGLE, asked: 1, percent: 100 },
  { name: "Grundlagen der Sicherheitstechnik", weight: SINGLE, asked: 2, percent: 50 },
];

const ITEMS: OralExamQuestion[] = THEMES.flatMap((t, ti) =>
  Array.from({ length: t.asked }, (_, i) => ({
    id: `i${ti}-${i}`,
    examId: "e1",
    questionId: `p${ti}-${i}`,
    orderKey: THEMES.slice(0, ti).reduce((s, x) => s + x.asked, 0) + i + 1,
    themeName: t.name,
    weight: t.weight === CORE ? 2 : 1,
    weightPercent: t.weight,
    rating: "richtig" as const,
    note: i === 0 ? "Sehr sicher" : null,
    candidateAnswer: i === 0 ? "Meine Antwort" : null,
    question: { excelId: `X-${ti}-${i}`, question: `Frage ${ti + 1}?`, answer: "Antwort", source: null },
  })),
);

/** An exam whose stored percent is 77.5 (the mixed-exam example). */
function makeExam(over: Partial<OralExam> = {}): OralExam {
  return {
    id: "e1",
    candidateId: "c1",
    candidate: { id: "c1", name: "Max Mustermann" },
    examDate: "2026-08-19T00:00:00.000Z",
    examiner: "Dr. Pruefer",
    status: "completed",
    createdAt: "2026-08-19T00:00:00.000Z",
    updatedAt: "2026-08-19T00:00:00.000Z",
    completedAt: "2026-08-19T00:00:00.000Z",
    maxPoints: 100,
    totalPoints: 0,
    percent: 77.5,
    result: "Bestanden",
    breakdown: THEMES.map((t) => ({
      themeName: t.name,
      weight: t.weight,
      asked: t.asked,
      achieved: (t.percent / 100) * t.asked,
      percent: t.percent,
      contribution: (t.percent / 100) * t.weight,
    })),
    items: ITEMS,
    ...over,
  };
}

function mockApi(exam: OralExam) {
  vi.spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = url.includes("/api/auth/me")
      ? { user: { id: "u1", username: "admin", role: "admin", active: true } }
      : url.includes("/api/oral/exams/e1")
        ? exam
        : { data: [], pagination: {} };
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
      headers: new Headers({ "content-type": "application/json" }),
    } as Response;
  }) as unknown as typeof fetch);
}

// The page reads the identity from the cache the auth layer writes.
beforeEach(() => {
  localStorage.setItem(
    "ihk-identity",
    JSON.stringify({ id: "u1", username: "admin", role: "admin", active: true }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function renderExamPage() {
  const Page = (await import("@/app/muendliche-pruefung/[id]/page")).default;
  render(<Page params={{ id: "e1" }} />);
  await waitFor(() => expect(screen.getByText(/Max Mustermann/)).toBeTruthy());
}

describe("oral result screen — percent only", () => {
  it("shows the overall percent with two decimals and the result", async () => {
    mockApi(makeExam());
    await renderExamPage();
    // 77.5 must render as "77,50 %" everywhere — the same value the PDF shows.
    // A rounded "78 %" here was the exact bug the customer reported.
    expect(screen.getAllByText("77,50 %").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("78 %")).toBeNull();
    expect(screen.getByText("Bestanden")).toBeTruthy();
  });

  it("never renders the word Punkte or any point value", async () => {
    mockApi(makeExam());
    await renderExamPage();
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/Punkte/);
    expect(text).not.toMatch(/\d+\s*\/\s*100\s*Punkte/);
  });

  it("renders the per-theme breakdown with 9 separate themes and new weights", async () => {
    mockApi(makeExam());
    await renderExamPage();
    const table = screen.getByText("Auswertung nach Themengebiet").closest("details")!;
    const rows = within(table).getAllByRole("row");
    // header + 9 themes + total row
    expect(rows.length).toBe(11);

    const bgb = rows.find((r) => r.textContent?.includes("Buergerliches Gesetzbuch"))!;
    expect(bgb.textContent).toContain("100 %");
    expect(bgb.textContent).toContain("16,67 %");

    const gew = rows.find((r) => r.textContent?.includes("Gewerberecht"))!;
    expect(gew.textContent).toContain("8,33 %");

    const rd = rows.find((r) =>
      r.textContent?.includes("Recht der oeffentlichen Sicherheit und Ordnung"),
    )!;
    expect(rd.textContent).toContain("8,33 %");

    // The Phase 11 merged label must not come back.
    expect(table.textContent).not.toContain("einschliesslich Gewerberecht");

    // The total row carries the overall result, unrounded.
    expect(within(table).getByText("Gesamtergebnis")).toBeTruthy();
    expect(table.textContent).toContain("77,50 %");
    expect(table.textContent).not.toContain("78 %");
  });

  it("shows a fractional theme result exactly (no premature rounding)", async () => {
    mockApi(
      makeExam({
        percent: 13.5,
        breakdown: [
          {
            themeName: "Buergerliches Gesetzbuch / Jedermannsrechte",
            weight: CORE,
            asked: 2,
            achieved: 1.5,
            percent: 75,
            contribution: 12.5,
          },
        ],
      }),
    );
    await renderExamPage();
    // 13.5 must not be flattened to 13 or 14 in the breakdown.
    expect(document.body.textContent).toContain("13,5");
  });

  it("keeps the PDF actions available for a completed exam", async () => {
    mockApi(makeExam());
    await renderExamPage();
    expect(screen.getByText("PDF öffnen")).toBeTruthy();
    expect(screen.getByText("PDF-Auswertung herunterladen")).toBeTruthy();
  });

  it("still renders a historical Phase 11 exam (8 themes, old weights)", async () => {
    mockApi(
      makeExam({
        status: "completed",
        percent: 50,
        breakdown: [
          {
            themeName: "Recht der oeffentlichen Sicherheit und Ordnung einschliesslich Gewerberecht",
            weight: 10,
            asked: 2,
            achieved: 1,
            percent: 50,
            contribution: 5,
          },
        ],
      }),
    );
    await renderExamPage();
    const table = screen.getByText("Auswertung nach Themengebiet").closest("details")!;
    expect(table.textContent).toContain("einschliesslich Gewerberecht");
    expect(table.textContent).toContain("50,00 %");
  });
});

describe("oral take screen — 15 questions and percent weights", () => {
  it("shows 'Frage 1 von 15', the progress bar and the core theme weight", async () => {
    mockApi(makeExam({ status: "in_progress", result: null, percent: 0 }));
    await renderExamPage();
    expect(screen.getByText("Frage 1 von 15")).toBeTruthy();
    const bar = document.querySelector(".oral-progress__fill") as HTMLElement;
    // 1/15 ≈ 6.67 % → rounded to 7 %.
    expect(bar.style.width).toBe("7%");
    const takeText = document.body.textContent ?? "";
    expect(takeText).toContain("Gewichtung: 16,67 %");
    // Rating buttons describe the share, not points.
    expect(screen.getAllByText("100 %").length).toBeGreaterThan(0);
    expect(screen.getAllByText("50 %").length).toBeGreaterThan(0);
    expect(screen.getAllByText("0 %").length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/Pkt\./);
  });

  it("shows the single-weight theme weight on its question", async () => {
    const items = ITEMS.map((it) => ({ ...it }));
    mockApi(
      makeExam({
        status: "in_progress",
        result: null,
        percent: 0,
        items: items.slice(6, 8), // the two Gewerberecht questions
      }),
    );
    await renderExamPage();
    expect(screen.getByText("Frage 1 von 2")).toBeTruthy();
    expect(document.body.textContent).toContain("Gewichtung: 8,33 %");
    expect(document.body.textContent).toContain("Gewerberecht");
  });

  it("lists all 15 questions in the Fragenübersicht with separate theme names", async () => {
    mockApi(makeExam({ status: "in_progress", result: null, percent: 0 }));
    await renderExamPage();
    expect(screen.getByText("Fragenübersicht (15)")).toBeTruthy();
    const details = screen.getByText("Fragenübersicht (15)").closest("details")!;
    const rows = within(details).getAllByRole("row");
    // header + 15 questions
    expect(rows.length).toBe(16);
    const text = details.textContent ?? "";
    expect(text).toContain("Gewerberecht");
    expect(text).toContain("Recht der oeffentlichen Sicherheit und Ordnung");
    expect(text).not.toContain("einschliesslich Gewerberecht");
  });
});
