// Completed-exam pagination in the oral overview.
//
// The page renders the REAL component against a stubbed API that paginates
// like the backend. Covered: 10-row pages, newest-first rendering, page
// navigation, the shorter last page, loading/error/empty states, running exams
// staying out of the completed list, examiner access and the delete/page-clamp
// interaction.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OralExam } from "@/lib/api";

vi.mock("next/navigation", () => ({
  usePathname: () => "/muendliche-pruefung",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

function exam(over: Partial<OralExam>): OralExam {
  return {
    id: "e1",
    candidateId: "c1",
    candidate: { id: "c1", name: "Max Mustermann" },
    examDate: "2026-08-19T00:00:00.000Z",
    examiner: "Dr. Prüfer",
    status: "completed",
    createdAt: "2026-08-19T00:00:00.000Z",
    updatedAt: "2026-08-19T00:00:00.000Z",
    completedAt: "2026-08-19T00:00:00.000Z",
    maxPoints: 100,
    totalPoints: 72,
    percent: 72,
    result: "Bestanden",
    items: [],
    ...over,
  };
}

/** `count` completed exams, oldest first; names follow the completion order. */
function makeCompleted(count: number): OralExam[] {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return exam({
      id: `done-${n}`,
      candidate: { id: `cand-${n}`, name: `Fertig ${String(n).padStart(2, "0")}` },
      status: "completed",
      completedAt: new Date(Date.UTC(2026, 0, 1, 10, n)).toISOString(),
      examDate: new Date(Date.UTC(2026, 0, 1, 9, n)).toISOString(),
      percent: 50 + n,
      result: "Bestanden",
    });
  });
}

function activeExam(n: number, status: "draft" | "in_progress" = "in_progress"): OralExam {
  return exam({
    id: `live-${n}`,
    candidate: { id: `cand-live-${n}`, name: `Laufend ${String(n).padStart(2, "0")}` },
    status,
    completedAt: null,
    result: null,
    percent: 0,
  });
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
    headers: new Headers({ "content-type": "application/json" }),
  } as Response;
}

function pageOf(exams: OralExam[], page: number, limit: number): Response {
  const start = (page - 1) * limit;
  return jsonResponse(200, {
    data: exams.slice(start, start + limit),
    pagination: {
      page,
      limit,
      total: exams.length,
      totalPages: Math.ceil(exams.length / limit) || 1,
    },
  });
}

interface MockOptions {
  completed?: OralExam[];
  active?: OralExam[];
  role?: "admin" | "examiner";
  failPage?: number;
  deferPage?: number;
}

interface MockState {
  calls: Array<{ url: string; method: string }>;
  release: () => void;
}

function mockApi(opts: MockOptions = {}): MockState {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state: MockState = { calls: [], release: () => release() };

  vi.spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    state.calls.push({ url, method });

    if (url.startsWith("/api/auth/me")) {
      const role = opts.role ?? "admin";
      return jsonResponse(200, {
        user: { id: "u1", username: role === "admin" ? "admin" : "anna", role, active: true },
      });
    }

    if (method === "DELETE") {
      const id = url.split("/api/oral/exams/")[1]?.split("?")[0];
      const list = opts.completed;
      if (list && id) {
        const idx = list.findIndex((e) => e.id === id);
        if (idx >= 0) list.splice(idx, 1);
      }
      return jsonResponse(200, { ok: true, deletedItems: 13, deletedCandidates: [] });
    }

    if (url.startsWith("/api/oral/exams?") || url === "/api/oral/exams") {
      const parsed = new URL(url, "http://localhost");
      const status = parsed.searchParams.get("status");
      const page = Number(parsed.searchParams.get("page") ?? "1") || 1;
      const limit = Number(parsed.searchParams.get("limit") ?? "50") || 50;

      if (status === "completed") {
        if (opts.deferPage === page) await gate;
        if (opts.failPage === page) {
          return jsonResponse(500, { error: "Serverfehler beim Laden" });
        }
        const sorted = [...(opts.completed ?? [])].sort(
          (a, b) => Date.parse(b.completedAt ?? "") - Date.parse(a.completedAt ?? ""),
        );
        return pageOf(sorted, page, limit);
      }
      if (status === "active") return pageOf(opts.active ?? [], page, limit);
      return pageOf([...(opts.completed ?? []), ...(opts.active ?? [])], page, limit);
    }

    return jsonResponse(404, { error: "not found" });
  }) as unknown as typeof fetch);

  return state;
}

async function renderPage(opts: MockOptions = {}): Promise<MockState> {
  const state = mockApi(opts);
  const { default: Page } = await import("@/app/muendliche-pruefung/page");
  render(<Page />);
  await screen.findByRole("heading", { name: "Abgeschlossene Prüfungen" });
  await waitFor(() =>
    expect(screen.queryByText("Lade abgeschlossene Prüfungen …")).not.toBeInTheDocument(),
  );
  return state;
}

function completedTable(): HTMLElement {
  return screen.getByRole("table", { name: "Abgeschlossene Prüfungen" });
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

describe("completed exam pagination", () => {
  it("shows at most 10 completed exams and requests the completed filter", async () => {
    const state = await renderPage({ completed: makeCompleted(37) });

    expect(within(completedTable()).getAllByRole("row")).toHaveLength(11);
    expect(screen.getByText("1–10 von 37 Prüfungen")).toBeInTheDocument();
    expect(screen.getByText("Seite 1 von 4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Vorherige Seite" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Nächste Seite" })).not.toBeDisabled();

    const call = state.calls.find(
      (c) => c.url.includes("status=completed") && c.url.includes("page=1"),
    );
    expect(call).toBeTruthy();
    expect(call!.url).toContain("limit=10");
  });

  it("renders the newest completed exam first", async () => {
    await renderPage({ completed: makeCompleted(12) });

    const rows = within(completedTable()).getAllByRole("row");
    expect(within(rows[1]).getByText("Fertig 12")).toBeInTheDocument();
    expect(within(rows[2]).getByText("Fertig 11")).toBeInTheDocument();
  });

  it("shows the examiner column between candidate and completion date", async () => {
    await renderPage({ completed: makeCompleted(2) });

    const headers = within(completedTable())
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers).toEqual([
      "Prüfling",
      "Dozent / Prüfer",
      "Abgeschlossen",
      "Ergebnis",
      "Status",
      "",
    ]);
  });

  it("renders different examiners and the fallback for a missing assignment", async () => {
    const completed = [
      exam({
        id: "done-chris",
        candidate: { id: "cand-chris", name: "Chris Prüfling" },
        examiner: "Chris B.",
        completedAt: "2026-08-19T12:00:00.000Z",
      }),
      exam({
        id: "done-nesrin",
        candidate: { id: "cand-nesrin", name: "Nesrin Prüfling" },
        examiner: "Dejan Popovic",
        completedAt: "2026-08-19T11:00:00.000Z",
      }),
      exam({
        id: "done-old",
        candidate: { id: "cand-old", name: "Alte Prüfung" },
        examiner: null,
        completedAt: "2026-08-19T10:00:00.000Z",
      }),
      exam({
        id: "done-blank",
        candidate: { id: "cand-blank", name: "Leere Zuordnung" },
        examiner: "   ",
        completedAt: "2026-08-19T09:00:00.000Z",
      }),
    ];
    await renderPage({ completed });

    const rows = within(completedTable()).getAllByRole("row");
    expect(within(rows[1]).getByText("Chris B.").closest("td")).toHaveClass("oral-examiner");
    expect(within(rows[2]).getByText("Dejan Popovic")).toBeInTheDocument();
    expect(within(rows[3]).getByText("Nicht hinterlegt")).toBeInTheDocument();
    expect(within(rows[4]).getByText("Nicht hinterlegt")).toBeInTheDocument();
  });

  it("keeps examiner assignments correct on page 2", async () => {
    const completed = makeCompleted(12).map((e, i) => ({
      ...e,
      examiner: `Prüfer ${String(i + 1).padStart(2, "0")}`,
    }));
    await renderPage({ completed });
    const user = userEvent.setup();

    expect(screen.getByText("Prüfer 12")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Seite 2" }));

    expect(await screen.findByText("Prüfer 02")).toBeInTheDocument();
    expect(screen.getByText("Prüfer 01")).toBeInTheDocument();
    expect(screen.queryByText("Prüfer 12")).not.toBeInTheDocument();
  });

  it("does not add the examiner column to the running-exams table", async () => {
    await renderPage({ completed: makeCompleted(1), active: [activeExam(1)] });

    const live = screen.getByRole("table", { name: "Laufende Prüfungen" });
    expect(within(live).queryByRole("columnheader", { name: "Dozent / Prüfer" })).toBeNull();
  });

  it("loads the next 10 exams on page 2", async () => {
    const state = await renderPage({ completed: makeCompleted(37) });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Seite 2" }));

    expect(await screen.findByText("Fertig 27")).toBeInTheDocument();
    expect(screen.getByText("11–20 von 37 Prüfungen")).toBeInTheDocument();
    expect(screen.getByText("Seite 2 von 4")).toBeInTheDocument();
    expect(within(completedTable()).queryByText("Fertig 37")).toBeNull();
    expect(screen.getByRole("button", { name: "Vorherige Seite" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Nächste Seite" })).not.toBeDisabled();
    expect(
      state.calls.some(
        (c) => c.url.includes("status=completed") && c.url.includes("page=2"),
      ),
    ).toBe(true);
  });

  it("shows only the remaining exams on the last page", async () => {
    await renderPage({ completed: makeCompleted(37) });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Seite 4" }));

    expect(await screen.findByText("Fertig 07")).toBeInTheDocument();
    expect(within(completedTable()).getAllByRole("row")).toHaveLength(8);
    expect(screen.getByText("31–37 von 37 Prüfungen")).toBeInTheDocument();
    expect(screen.getByText("Seite 4 von 4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Nächste Seite" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Vorherige Seite" })).not.toBeDisabled();
  });

  it("keeps running exams out of the completed list", async () => {
    await renderPage({
      completed: [exam({ id: "done", candidate: { id: "c1", name: "Fertig Frieda" } })],
      active: [activeExam(1), activeExam(2, "draft")],
    });

    const done = completedTable();
    const live = screen.getByRole("table", { name: "Laufende Prüfungen" });
    expect(within(done).getByText("Fertig Frieda")).toBeInTheDocument();
    expect(within(done).queryByText("Laufend 01")).toBeNull();
    expect(within(live).getByText("Laufend 01")).toBeInTheDocument();
    expect(within(live).getByText("Laufend 02")).toBeInTheDocument();
    expect(within(live).queryByText("Fertig Frieda")).toBeNull();
  });

  it("shows a loading state while switching pages", async () => {
    const state = await renderPage({ completed: makeCompleted(37), deferPage: 2 });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Seite 2" }));
    expect(await screen.findByText("Lade abgeschlossene Prüfungen …")).toBeInTheDocument();

    state.release();
    expect(await screen.findByText("Fertig 27")).toBeInTheDocument();
  });

  it("shows a retryable error when a page cannot be loaded", async () => {
    const state = await renderPage({ completed: makeCompleted(37), failPage: 2 });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Seite 2" }));
    expect(await screen.findByText("Serverfehler beim Laden")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await waitFor(() =>
      expect(
        state.calls.filter(
          (c) => c.url.includes("status=completed") && c.url.includes("page=2"),
        ).length,
      ).toBeGreaterThanOrEqual(2),
    );
  });

  it("shows the empty state when no completed exams exist", async () => {
    await renderPage({ completed: [], active: [] });

    expect(screen.getByText("Noch keine abgeschlossenen Prüfungen vorhanden.")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Seiten navigation" })).toBeNull();
  });

  it("lets an examiner navigate the completed pages", async () => {
    localStorage.setItem(
      "ihk-identity",
      JSON.stringify({ id: "u2", username: "pruefer", role: "examiner", active: true }),
    );
    await renderPage({ completed: makeCompleted(37), role: "examiner" });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Seite 2" }));
    expect(await screen.findByText("Fertig 27")).toBeInTheDocument();
    expect(screen.getByText("Seite 2 von 4")).toBeInTheDocument();
  });

  it("clamps to the previous page when the last row is deleted", async () => {
    await renderPage({ completed: makeCompleted(31) });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Seite 4" }));
    expect(await screen.findByText("Fertig 01")).toBeInTheDocument();

    await user.click(within(completedTable()).getByRole("button", { name: "Löschen" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    expect(await screen.findByText("Seite 3 von 3")).toBeInTheDocument();
    expect(screen.getByText("21–30 von 30 Prüfungen")).toBeInTheDocument();
    expect(within(completedTable()).queryByText("Fertig 01")).toBeNull();
    expect(within(completedTable()).getAllByRole("row")).toHaveLength(11);
  });
});
