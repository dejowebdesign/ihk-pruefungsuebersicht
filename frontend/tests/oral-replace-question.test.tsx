// Random question replacement in the live oral-exam screen.
//
// These tests render the REAL page component against a stubbed fetch. They
// cover the icon button, the successful swap, the "no replacement" message,
// the completed-exam case, examiner access and the in-flight disabled state.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OralExam, OralExamQuestion } from "@/lib/api";

vi.mock("next/navigation", () => ({
  usePathname: () => "/muendliche-pruefung/e1",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const THEMES = [
  "Buergerliches Gesetzbuch / Jedermannsrechte",
  "Straf- und Verfahrensrecht",
  "Umgang mit Menschen / Deeskalation",
  "Gewerberecht",
  "Recht der oeffentlichen Sicherheit und Ordnung",
  "Datenschutzrecht",
  "Unfallverhuetungsvorschriften",
  "Umgang mit Waffen",
  "Grundlagen der Sicherheitstechnik",
];

function makeItems(): OralExamQuestion[] {
  return Array.from({ length: 15 }, (_, i) => {
    const order = i + 1;
    return {
      id: `i${order}`,
      examId: "e1",
      questionId: `q${order}`,
      orderKey: order,
      themeName: THEMES[i % THEMES.length],
      weight: i < 3 ? 2 : 1,
      weightPercent: i < 3 ? 100 / 6 : 100 / 12,
      rating: null,
      note: null,
      candidateAnswer: null,
      question: {
        excelId: `T-${String(order).padStart(2, "0")}`,
        question: `Frage ${order}?`,
        answer: `Antwort ${order}.`,
        source: null,
      },
    };
  });
}

function makeExam(over: Partial<OralExam> = {}): OralExam {
  return {
    id: "e1",
    candidateId: "c1",
    candidate: { id: "c1", name: "Max Mustermann" },
    examDate: "2026-08-19T00:00:00.000Z",
    examiner: "Dr. Pruefer",
    status: "in_progress",
    createdAt: "2026-08-19T00:00:00.000Z",
    updatedAt: "2026-08-19T00:00:00.000Z",
    completedAt: null,
    maxPoints: 100,
    totalPoints: 0,
    percent: 0,
    result: null,
    breakdown: [],
    items: makeItems(),
    ...over,
  };
}

interface MockState {
  exam: OralExam;
  calls: Array<{ url: string; method: string }>;
  failReplace: boolean;
  deferReplace: boolean;
  releaseReplace: () => void;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
    headers: new Headers({ "content-type": "application/json" }),
  } as Response;
}

function mockApi(
  role: "admin" | "examiner",
  opts: { failReplace?: boolean; deferReplace?: boolean; completed?: boolean } = {},
): MockState {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state: MockState = {
    exam: makeExam(opts.completed ? { status: "completed", completedAt: "2026-08-19T10:00:00.000Z" } : {}),
    calls: [],
    failReplace: Boolean(opts.failReplace),
    deferReplace: Boolean(opts.deferReplace),
    releaseReplace: () => release(),
  };

  vi.spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    state.calls.push({ url, method });

    if (url.includes("/api/auth/me")) {
      return jsonResponse({
        user: { id: "u1", username: role, role, active: true },
      });
    }

    if (url.includes("/questions/1/replace")) {
      if (state.deferReplace) await gate;
      if (state.failReplace) {
        return jsonResponse(
          { error: "no replacement question available in this theme" },
          409,
        );
      }
      const current = state.exam.items![0];
      const replacement: OralExamQuestion = {
        ...current,
        questionId: "q-new",
        rating: null,
        note: null,
        candidateAnswer: null,
        question: {
          excelId: "BGB-99",
          question: "Ersatzfrage?",
          answer: "Ersatzantwort.",
          source: null,
        },
      };
      state.exam = {
        ...state.exam,
        items: state.exam.items!.map((item, index) => (index === 0 ? replacement : item)),
      };
      return jsonResponse({
        ok: true,
        item: replacement,
        replaced: {
          questionId: current.questionId,
          excelId: current.question.excelId,
          questionText: current.question.question,
          answerText: current.question.answer,
          rating: null,
          points: 0,
          note: null,
          candidateAnswer: null,
        },
      });
    }

    if (url.includes("/api/oral/exams/e1")) {
      return jsonResponse(state.exam);
    }

    return jsonResponse({ data: [], pagination: { page: 1, limit: 10, total: 0, totalPages: 1 } });
  }) as unknown as typeof fetch);

  return state;
}

async function renderExam(
  role: "admin" | "examiner" = "admin",
  opts: { failReplace?: boolean; deferReplace?: boolean; completed?: boolean } = {},
) {
  const state = mockApi(role, opts);
  const Page = (await import("@/app/muendliche-pruefung/[id]/page")).default;
  render(<Page params={{ id: "e1" }} />);
  await screen.findByText(/Max Mustermann/);
  return state;
}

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

describe("oral question replacement", () => {
  it("shows a refresh-cw icon button with the tooltip next to the question", async () => {
    await renderExam();

    const button = screen.getByRole("button", { name: "Frage zufällig austauschen" });
    expect(button).toHaveAttribute("title", "Frage zufällig austauschen");
    expect(button.querySelector("svg")).toBeTruthy();
    expect(button.closest(".oral-take__question-row")?.textContent).toContain("Frage 1?");
    // Icon-only: no extra visible label.
    expect(button.textContent?.trim()).toBe("");
  });

  it("swaps the current question and shows a success notice", async () => {
    const state = await renderExam();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Frage zufällig austauschen" }));

    expect(await screen.findByText("Ersatzfrage?")).toBeTruthy();
    expect(screen.getByText("Ersatzantwort.")).toBeTruthy();
    expect(screen.queryByText("Frage 1?")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Frage wurde zufällig ausgetauscht.");
    expect(
      state.calls.some(
        (c) => c.method === "POST" && c.url.endsWith("/questions/1/replace"),
      ),
    ).toBe(true);
    // The fresh question starts unrated.
    expect(document.querySelector('[data-rate="richtig"]')?.getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("keeps the question and explains when no replacement is available", async () => {
    await renderExam("admin", { failReplace: true });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Frage zufällig austauschen" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Im Themenbereich ist keine weitere Frage verfügbar.",
    );
    expect(screen.getByText("Frage 1?")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not offer the button on a completed exam", async () => {
    await renderExam("admin", { completed: true });
    expect(
      screen.queryByRole("button", { name: "Frage zufällig austauschen" }),
    ).toBeNull();
  });

  it("is available to examiners", async () => {
    localStorage.setItem(
      "ihk-identity",
      JSON.stringify({ id: "u2", username: "pruefer", role: "examiner", active: true }),
    );
    const state = await renderExam("examiner");
    const user = userEvent.setup();

    const button = screen.getByRole("button", { name: "Frage zufällig austauschen" });
    await user.click(button);

    expect(await screen.findByText("Ersatzfrage?")).toBeTruthy();
    expect(
      state.calls.some(
        (c) => c.method === "POST" && c.url.endsWith("/questions/1/replace"),
      ),
    ).toBe(true);
  });

  it("disables the button while the replacement is in flight", async () => {
    const state = await renderExam("admin", { deferReplace: true });
    const user = userEvent.setup();
    const button = screen.getByRole("button", { name: "Frage zufällig austauschen" });

    await user.click(button);
    await waitFor(() => expect(button).toBeDisabled());

    state.releaseReplace();
    expect(await screen.findByText("Ersatzfrage?")).toBeTruthy();
  });
});
