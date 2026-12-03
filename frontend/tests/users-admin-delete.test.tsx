// Admin user management — delete action, confirmation and safety guards.
//
// The real page, real api client and real ConfirmDialog run against a stubbed
// fetch. The list is refreshed after a successful delete, so the test also
// proves that the deleted row disappears from normal user management.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ManagedUser } from "@/lib/api";

function managedUser(over: Partial<ManagedUser>): ManagedUser {
  return {
    id: "u1",
    username: "examiner",
    role: "examiner",
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    disabledAt: null,
    ...over,
  };
}

interface MockOptions {
  users: ManagedUser[];
  me?: { id: string; username: string; role: "admin" | "examiner"; active: boolean };
  listStatus?: number;
  deleteStatus?: number;
  deleteError?: string;
}

function mockApi(opts: MockOptions) {
  let users = [...opts.users];
  const calls: Array<{ url: string; method: string }> = [];
  const me = opts.me ?? { id: "u-admin", username: "admin", role: "admin", active: true };

  vi.spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    calls.push({ url, method });

    const json = (status: number, body: unknown) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(body),
      }) as unknown as Response;

    if (url === "/api/auth/me") return json(200, { user: me });

    if (url === "/api/users" && method === "GET") {
      return opts.listStatus && opts.listStatus >= 400
        ? json(opts.listStatus, { error: "Benutzer konnten nicht geladen werden." })
        : json(200, { data: users });
    }

    if (url.startsWith("/api/users/") && method === "DELETE") {
      if (opts.deleteStatus && opts.deleteStatus >= 400) {
        return json(opts.deleteStatus, { error: opts.deleteError ?? "Löschen fehlgeschlagen." });
      }
      const id = url.split("/").pop();
      const target = users.find((u) => u.id === id);
      users = users.filter((u) => u.id !== id);
      return json(200, {
        user: { ...(target ?? managedUser({})), active: false, disabledAt: new Date().toISOString() },
      });
    }

    return json(404, { error: "not found" });
  }) as typeof fetch);

  return calls;
}

async function renderPage() {
  const { default: UsersPage } = await import("@/app/admin/users/page");
  render(<UsersPage />);
  await screen.findByText("Benutzerverwaltung");
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe("Benutzer löschen", () => {
  it("shows the delete action and asks for confirmation before sending a request", async () => {
    const calls = mockApi({ users: [managedUser({ id: "u1", username: "del-examiner" })] });
    await renderPage();

    const row = (await screen.findByText("del-examiner")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Löschen" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("Benutzer löschen?")).toBeInTheDocument();
    expect(within(dialog).getByText("del-examiner")).toBeInTheDocument();
    expect(within(dialog).getByText(/Möchtest du den Benutzer/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Historische Prüfungsdaten bleiben erhalten/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("cancelling sends no request and keeps the row", async () => {
    const calls = mockApi({ users: [managedUser({ id: "u1", username: "del-examiner" })] });
    await renderPage();

    const row = (await screen.findByText("del-examiner")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Löschen" }));
    await screen.findByRole("alertdialog");
    await userEvent.click(screen.getByRole("button", { name: "Abbrechen" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(screen.getByText("del-examiner")).toBeInTheDocument();
  });

  it("confirms, deletes, refreshes the list and shows a success message", async () => {
    const calls = mockApi({
      users: [
        managedUser({ id: "u1", username: "del-examiner" }),
        managedUser({ id: "u2", username: "bleibt-examiner" }),
      ],
    });
    await renderPage();

    const row = (await screen.findByText("del-examiner")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Löschen" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Benutzer löschen" }));

    await waitFor(() => {
      expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/users/u1")).toBe(true);
    });
    await waitFor(() => expect(screen.queryByText("del-examiner")).not.toBeInTheDocument());
    expect(screen.getByText("bleibt-examiner")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("wurde gelöscht");
    expect(calls.filter((c) => c.url === "/api/users" && c.method === "GET").length).toBeGreaterThan(
      1,
    );
  });

  it("shows a readable error and keeps the user when the delete fails", async () => {
    mockApi({
      users: [managedUser({ id: "u1", username: "del-examiner" })],
      deleteStatus: 400,
      deleteError: "Der Benutzer kann nicht gelöscht werden.",
    });
    await renderPage();

    const row = (await screen.findByText("del-examiner")).closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Löschen" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Benutzer löschen" }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Der Benutzer kann nicht gelöscht werden."),
    );
    expect(screen.getByText("del-examiner")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("disables deleting yourself", async () => {
    mockApi({
      me: { id: "u-admin", username: "admin", role: "admin", active: true },
      users: [
        managedUser({ id: "u-admin", username: "admin", role: "admin" }),
        managedUser({ id: "u-admin2", username: "admin2", role: "admin" }),
      ],
    });
    await renderPage();

    const row = (await screen.findByText("admin")).closest("tr")!;
    expect(within(row).getByRole("button", { name: "Löschen" })).toBeDisabled();
    expect(within(row).getByRole("button", { name: "Löschen" })).toHaveAttribute(
      "title",
      "Das eigene Konto kann nicht gelöscht werden.",
    );
  });

  it("disables deleting the last active administrator", async () => {
    mockApi({
      me: { id: "u-admin2", username: "admin2", role: "admin", active: true },
      users: [managedUser({ id: "u-admin", username: "admin", role: "admin" })],
    });
    await renderPage();

    const row = (await screen.findByText("admin")).closest("tr")!;
    expect(within(row).getByRole("button", { name: "Löschen" })).toBeDisabled();
    expect(within(row).getByRole("button", { name: "Löschen" })).toHaveAttribute(
      "title",
      "Das letzte aktive Administratorkonto kann nicht gelöscht werden.",
    );
  });

  it("shows the list error state", async () => {
    mockApi({ users: [], listStatus: 500 });
    await renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Benutzer konnten nicht geladen werden.",
    );
  });
});
