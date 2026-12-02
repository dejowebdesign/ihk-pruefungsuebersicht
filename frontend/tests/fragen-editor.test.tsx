// Admin question editor (/admin/fragen-editor).
//
// The real page, the real api client and the real ConfirmDialog run against a
// stubbed fetch, so the form, the search/filter/pagination wiring and the
// unsaved-changes guard are exercised end to end.

import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OralQuestion, OralTheme } from "@/lib/api";

const THEMES: OralTheme[] = [
  {
    id: "t1",
    orderKey: 1,
    name: "Buergerliches Gesetzbuch / Jedermannsrechte",
    weight: 18,
  },
  { id: "t2", orderKey: 2, name: "Straf- und Verfahrensrecht", weight: 18 },
];

function themeFor(id: string): OralQuestion["theme"] {
  const theme = THEMES.find((t) => t.id === id) ?? THEMES[0];
  return { name: theme.name, weight: theme.weight, orderKey: theme.orderKey };
}

function question(over: Partial<OralQuestion> = {}): OralQuestion {
  const themeId = over.themeId ?? "t1";
  return {
    id: "q1",
    excelId: "BGB-01",
    themeId,
    nr: 1,
    source: "Pruefungsmatrix.xlsx",
    question: "Frage A?",
    answer: "Antwort A",
    checked: "ja",
    theme: themeFor(themeId),
    ...over,
  };
}

const DEFAULT_POOL: OralQuestion[] = [
  question(),
  question({
    id: "q2",
    excelId: "StGB-01",
    themeId: "t2",
    nr: 1,
    question: "Frage B?",
    answer: "Antwort B",
  }),
];

interface Call {
  url: string;
  method: string;
  body?: unknown;
}

interface MockOptions {
  role?: "admin" | "examiner";
  initialPool?: OralQuestion[];
  holdPool?: boolean;
  failPool?: boolean;
  failCreate?: boolean;
  failDelete?: boolean;
  archiveDelete?: boolean;
}

function mockApi(opts: MockOptions = {}) {
  const state = {
    pool: (opts.initialPool ?? DEFAULT_POOL).map((q) => ({ ...q })),
    calls: [] as Call[],
    failPool: opts.failPool ?? false,
    failCreate: opts.failCreate ?? false,
    failDelete: opts.failDelete ?? false,
  };
  let releasePool: (() => void) | null = null;
  const poolGate = opts.holdPool
    ? new Promise<void>((resolve) => {
        releasePool = resolve;
      })
    : Promise.resolve();

  vi.spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    state.calls.push({ url, method, body });

    const json = (status: number, payload: unknown) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(payload),
      }) as unknown as Response;

    if (url.startsWith("/api/auth/me")) {
      return json(200, {
        user: {
          id: "u1",
          username: opts.role === "examiner" ? "anna" : "admin",
          role: opts.role ?? "admin",
          active: true,
        },
      });
    }
    if (url.startsWith("/api/oral/themes")) {
      return json(200, { data: THEMES });
    }
    if (url.startsWith("/api/oral/pool?")) {
      await poolGate;
      if (state.failPool) {
        state.failPool = false;
        return json(500, { error: "Pool nicht erreichbar" });
      }
      const params = new URL(url, "http://test").searchParams;
      const q = (params.get("q") ?? "").toLowerCase();
      const themeId = params.get("themeId") ?? "";
      const page = Number(params.get("page") ?? "1");
      const limit = Number(params.get("limit") ?? "10");
      const filtered = state.pool.filter(
        (item) =>
          (!themeId || item.themeId === themeId) &&
          (!q ||
            item.question.toLowerCase().includes(q) ||
            (item.answer ?? "").toLowerCase().includes(q) ||
            item.excelId.toLowerCase().includes(q)),
      );
      return json(200, {
        data: filtered.slice((page - 1) * limit, page * limit),
        pagination: {
          page,
          limit,
          total: filtered.length,
          totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
        },
      });
    }
    if (url === "/api/oral/pool" && method === "POST") {
      if (state.failCreate) {
        state.failCreate = false;
        return json(400, { error: "unknown themeId" });
      }
      const created = question({
        id: `created-${state.pool.length + 1}`,
        excelId: `MAN-test-${state.pool.length + 1}`,
        themeId: body?.themeId as string,
        question: body?.question as string,
        answer: body?.answer as string,
        source: null,
        checked: null,
      });
      state.pool.push(created);
      return json(201, created);
    }
    const itemMatch = url.match(/^\/api\/oral\/pool\/([^?]+)$/);
    if (itemMatch && method === "PATCH") {
      const id = decodeURIComponent(itemMatch[1]);
      const index = state.pool.findIndex((item) => item.id === id);
      if (index === -1) return json(404, { error: "question not found" });
      const updated: OralQuestion = {
        ...state.pool[index],
        themeId: body?.themeId as string,
        question: body?.question as string,
        answer: body?.answer as string,
        theme: themeFor(body?.themeId as string),
      };
      state.pool[index] = updated;
      return json(200, updated);
    }
    if (itemMatch && method === "DELETE") {
      if (state.failDelete) {
        state.failDelete = false;
        return json(500, { error: "Löschen nicht möglich" });
      }
      const id = decodeURIComponent(itemMatch[1]);
      state.pool = state.pool.filter((item) => item.id !== id);
      return json(200, {
        ok: true,
        id,
        archived: opts.archiveDelete ?? false,
        deleted: !(opts.archiveDelete ?? false),
      });
    }
    return json(404, { error: "not found" });
  }) as typeof fetch);

  return { state, releasePool: () => releasePool?.() };
}

async function renderEditor() {
  const { default: FragenEditorPage } = await import("@/app/admin/fragen-editor/page");
  render(<FragenEditorPage />);
}

async function waitForThemes() {
  const select = await screen.findByLabelText("Themenbereich *");
  await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(THEMES.length + 1));
}

describe("layout and loading", () => {
  it("renders the editor and loads the themes from the API", async () => {
    const { state } = mockApi();
    await renderEditor();

    expect(screen.getByRole("heading", { name: "Fragen-Editor" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "← Zur Verwaltung" })).toHaveAttribute(
      "href",
      "/admin",
    );
    await waitForThemes();

    expect(await screen.findByText("Frage A?")).toBeInTheDocument();
    expect(screen.getByText("Frage B?")).toBeInTheDocument();
    expect(state.calls.some((c) => c.url.startsWith("/api/oral/themes"))).toBe(true);
    expect(state.calls.some((c) => c.url.startsWith("/api/oral/pool?"))).toBe(true);
  });

  it("shows a loading state while the pool request is pending", async () => {
    const { releasePool } = mockApi({ holdPool: true });
    await renderEditor();

    expect(screen.getByText("Fragen werden geladen …")).toBeInTheDocument();
    releasePool();
    expect(await screen.findByText("Frage A?")).toBeInTheDocument();
  });

  it("shows an error state with retry when the pool fails", async () => {
    mockApi({ failPool: true });
    await renderEditor();

    expect(await screen.findByText("Pool nicht erreichbar")).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "Erneut versuchen" });
    await userEvent.click(retry);

    expect(await screen.findByText("Frage A?")).toBeInTheDocument();
  });
});

describe("creating a question", () => {
  it("posts the form and shows the new question immediately", async () => {
    const { state } = mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.selectOptions(screen.getByLabelText("Themenbereich *"), "t1");
    await user.type(screen.getByLabelText("Prüfungsfrage *"), "Neue Frage?");
    await user.type(
      screen.getByLabelText("Musterantwort / Erwartungshorizont *"),
      "Neue Musterantwort.",
    );
    await user.click(screen.getByRole("button", { name: "Frage anlegen" }));

    expect(await screen.findByText(/wurde angelegt und in der Liste angezeigt/)).toBeInTheDocument();
    const post = state.calls.find((c) => c.method === "POST");
    expect(post?.url).toBe("/api/oral/pool");
    expect(post?.body).toEqual({
      themeId: "t1",
      question: "Neue Frage?",
      answer: "Neue Musterantwort.",
    });

    // Form is reset …
    expect((screen.getByLabelText("Prüfungsfrage *") as HTMLTextAreaElement).value).toBe("");
    expect(
      (screen.getByLabelText("Musterantwort / Erwartungshorizont *") as HTMLTextAreaElement).value,
    ).toBe("");
    // … and the list is refreshed with the new question visible.
    expect(await screen.findByText("Neue Frage?")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        state.calls.some((c) => c.method === "GET" && c.url.includes("q=MAN-test-3")),
      ).toBe(true),
    );
  });

  it("validates every required field without calling the API", async () => {
    const { state } = mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.click(screen.getByRole("button", { name: "Frage anlegen" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Bitte einen Themenbereich auswählen.");

    await user.selectOptions(screen.getByLabelText("Themenbereich *"), "t1");
    await user.click(screen.getByRole("button", { name: "Frage anlegen" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Bitte eine Prüfungsfrage eingeben.");

    await user.type(screen.getByLabelText("Prüfungsfrage *"), "Frage ohne Antwort?");
    await user.click(screen.getByRole("button", { name: "Frage anlegen" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Bitte eine Musterantwort / einen Erwartungshorizont eingeben.",
    );

    expect(state.calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("surfaces a backend error and keeps the input", async () => {
    mockApi({ failCreate: true });
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.selectOptions(screen.getByLabelText("Themenbereich *"), "t1");
    await user.type(screen.getByLabelText("Prüfungsfrage *"), "Bleibt stehen?");
    await user.type(screen.getByLabelText("Musterantwort / Erwartungshorizont *"), "Antwort.");
    await user.click(screen.getByRole("button", { name: "Frage anlegen" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("unknown themeId");
    expect((screen.getByLabelText("Prüfungsfrage *") as HTMLTextAreaElement).value).toBe(
      "Bleibt stehen?",
    );
  });
});

describe("search, filter and selection", () => {
  it("searches the question and answer text", async () => {
    const { state } = mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.type(screen.getByLabelText("Suche in Frage, Musterantwort oder ID"), "Frage B");
    await waitFor(() =>
      expect(state.calls.some((c) => c.url.includes("q=Frage+B"))).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText("Frage A?")).not.toBeInTheDocument());
    expect(screen.getByText("Frage B?")).toBeInTheDocument();
  });

  it("filters by theme", async () => {
    const { state } = mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.selectOptions(screen.getByLabelText("Themenbereich"), "t2");
    await waitFor(() =>
      expect(state.calls.some((c) => c.url.includes("themeId=t2"))).toBe(true),
    );
    await waitFor(() => expect(screen.queryByText("Frage A?")).not.toBeInTheDocument());
    expect(screen.getByText("Frage B?")).toBeInTheDocument();
  });

  it("selects a question and fills the form with its data", async () => {
    mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.click(screen.getByRole("button", { name: /Frage A\?/ }));

    expect(screen.getByText("Frage bearbeiten")).toBeInTheDocument();
    expect(screen.getByLabelText("Themenbereich *")).toHaveValue("t1");
    expect((screen.getByLabelText("Prüfungsfrage *") as HTMLTextAreaElement).value).toBe(
      "Frage A?",
    );
    expect(
      (screen.getByLabelText("Musterantwort / Erwartungshorizont *") as HTMLTextAreaElement).value,
    ).toBe("Antwort A");
    expect(screen.getByRole("button", { name: /Frage A\?/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(screen.getByText("Ausgewählt")).toBeInTheDocument();
  });

  it("saves an edit through PATCH and keeps the selection", async () => {
    const { state } = mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.click(screen.getByRole("button", { name: /Frage A\?/ }));
    const textarea = screen.getByLabelText("Prüfungsfrage *");
    await user.clear(textarea);
    await user.type(textarea, "Geänderte Frage?");
    await user.click(screen.getByRole("button", { name: "Änderungen speichern" }));

    expect(await screen.findByText(/wurde gespeichert/)).toBeInTheDocument();
    const patch = state.calls.find((c) => c.method === "PATCH");
    expect(patch?.url).toBe("/api/oral/pool/q1");
    expect(patch?.body).toEqual({
      themeId: "t1",
      question: "Geänderte Frage?",
      answer: "Antwort A",
    });
    expect(screen.getByRole("button", { name: /Geänderte Frage\?/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });
});

describe("unsaved-changes guard", () => {
  it("asks before switching to another question and can cancel", async () => {
    mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.click(screen.getByRole("button", { name: /Frage A\?/ }));
    const textarea = screen.getByLabelText("Prüfungsfrage *");
    await user.clear(textarea);
    await user.type(textarea, "Noch nicht gespeichert");

    await user.click(screen.getByRole("button", { name: /Frage B\?/ }));
    expect(await screen.findByText("Ungespeicherte Änderungen")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(screen.queryByText("Ungespeicherte Änderungen")).not.toBeInTheDocument();
    // Nothing was discarded.
    expect((screen.getByLabelText("Prüfungsfrage *") as HTMLTextAreaElement).value).toBe(
      "Noch nicht gespeichert",
    );

    await user.click(screen.getByRole("button", { name: /Frage B\?/ }));
    await user.click(await screen.findByRole("button", { name: "Änderungen verwerfen" }));
    expect((screen.getByLabelText("Prüfungsfrage *") as HTMLTextAreaElement).value).toBe(
      "Frage B?",
    );
  });

  it("guards leaving edit mode for a new question", async () => {
    mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.click(screen.getByRole("button", { name: /Frage A\?/ }));
    await user.type(screen.getByLabelText("Prüfungsfrage *"), " geändert");

    await user.click(screen.getByRole("button", { name: "Neue Frage" }));
    expect(await screen.findByText("Ungespeicherte Änderungen")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Änderungen verwerfen" }));

    expect(screen.getByText("Neue Frage erstellen")).toBeInTheDocument();
    expect((screen.getByLabelText("Prüfungsfrage *") as HTMLTextAreaElement).value).toBe("");
    expect(screen.queryByText("Ausgewählt")).not.toBeInTheDocument();
  });

  it("registers a beforeunload guard only while dirty", async () => {
    mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.click(screen.getByRole("button", { name: /Frage A\?/ }));
    await user.type(screen.getByLabelText("Prüfungsfrage *"), " geändert");

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);

    await user.click(screen.getByRole("button", { name: "Neue Frage" }));
    await user.click(await screen.findByRole("button", { name: "Änderungen verwerfen" }));

    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
  });
});

describe("deleting a question", () => {
  it("asks for confirmation and shows the affected question", async () => {
    const { state } = mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.click(screen.getByRole("button", { name: "Frage BGB-01 löschen" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByText("Möchtest du diese Frage wirklich löschen?")).toBeInTheDocument();
    expect(within(screen.getByRole("alertdialog")).getByText("Frage A?")).toBeInTheDocument();
    expect(state.calls.some((c) => c.method === "DELETE")).toBe(false);

    await user.click(screen.getByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(state.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("deletes the confirmed question, refreshes the list and reports success", async () => {
    const { state } = mockApi();
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.click(screen.getByRole("button", { name: "Frage BGB-01 löschen" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    expect(await screen.findByText(/Frage BGB-01 wurde gelöscht/)).toBeInTheDocument();
    expect(state.calls.some((c) => c.method === "DELETE" && c.url === "/api/oral/pool/q1")).toBe(
      true,
    );
    await waitFor(() => expect(screen.queryByText("Frage A?")).not.toBeInTheDocument());
    expect(screen.getByText("Frage B?")).toBeInTheDocument();
  });

  it("reports an archived question differently and removes it from the list", async () => {
    mockApi({ archiveDelete: true });
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.click(screen.getByRole("button", { name: "Frage BGB-01 löschen" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    expect(await screen.findByText(/wurde archiviert/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Frage A?")).not.toBeInTheDocument());
  });

  it("surfaces a delete error and keeps the question", async () => {
    mockApi({ failDelete: true });
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage A?");

    await user.click(screen.getByRole("button", { name: "Frage BGB-01 löschen" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Löschen" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Löschen nicht möglich");
    expect(screen.getByText("Frage A?")).toBeInTheDocument();
  });
});

describe("pagination", () => {
  it("loads the next page with the same search/filter", async () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      question({
        id: `p${i + 1}`,
        excelId: `BGB-${String(i + 1).padStart(2, "0")}`,
        question: `Frage Nummer ${i + 1}?`,
        answer: `Antwort ${i + 1}`,
      }),
    );
    const { state } = mockApi({ initialPool: many });
    const user = userEvent.setup();
    await renderEditor();
    await waitForThemes();
    await screen.findByText("Frage Nummer 1?");

    expect(screen.getByText("Seite 1 von 2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Weiter →" }));

    await waitFor(() =>
      expect(state.calls.some((c) => c.url.includes("page=2"))).toBe(true),
    );
    expect(await screen.findByText("Frage Nummer 11?")).toBeInTheDocument();
    expect(screen.getByText("Seite 2 von 2")).toBeInTheDocument();
  });
});
