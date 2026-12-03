import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import type { IhkDetail } from "@/lib/api";
import { riskMeta, weightMetricLabel } from "@/lib/exam-focus";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import IhkDetailPage from "@/app/ihk/[id]/page";

const detail: IhkDetail = {
  id: "loc-1",
  nr: 1,
  ihkShortName: "Aachen",
  officialName: "Industrie- und Handelskammer Aachen",
  bundesland: "Nordrhein-Westfalen",
  skp: "✅",
  writtenForm: "Laptop/PC",
  writtenResultImmediate: "nein",
  sameDay: "nein",
  intervalWrittenOral: "2-3 Wochen",
  examinerCount: "3",
  groupFormat: "Gruppe bis 5",
  fallbeispiel: "ja",
  koFallbeispiel: "nein",
  punktesystem: "ja",
  vorbereitung: "15 Minuten",
  notizen: "ja",
  dataState: "aktuell",
  lastUpdatedRaw: "2026-01-01",
  bezirk: "Aachen",
  adresse: "Teststraße 1",
  telefon: "0241 1",
  website: "https://example.test",
  ansprechpartner: "Max Mustermann",
  durchwahl: "123",
  email: "test@example.test",
  routeUrl: null,
  sourceSheetId: "sheet-1",
  sourceSheet: { id: "sheet-1", originalName: "Übersicht", gid: "0", sheetType: "IHK" },
  importRun: { id: "run-1", startedAt: "2026-01-01T00:00:00Z", finishedAt: null },
  semantics: [],
  examFocus: {
    id: "focus-1",
    sourceSheetName: "Aachen",
    sourceRowNumber: null,
    mainFocusRaw: "RdöSuO, BGB, StGB/StPO",
    mainFocus: ["RdöSuO", "BGB", "StGB/StPO"],
    warnings: [],
    topics: [
      { id: "t1", name: "Sehr gering", riskLevel: 1, riskLabel: "Sehr gering", riskRaw: "🟢 1", reason: "Kurze Begründung", sortOrder: 1, sourceRowNumber: 20 },
      { id: "t2", name: "Gering", riskLevel: 2, riskLabel: "Gering", riskRaw: "🟡 2", reason: "Kurze Begründung", sortOrder: 2, sourceRowNumber: 21 },
      { id: "t3", name: "Mittel", riskLevel: 3, riskLabel: "Mittel", riskRaw: "🟠 3", reason: "Kurze Begründung", sortOrder: 3, sourceRowNumber: 22 },
      { id: "t4", name: "Hoch", riskLevel: 4, riskLabel: "Hoch", riskRaw: "🔴 4", reason: "Kurze Begründung", sortOrder: 4, sourceRowNumber: 23 },
      { id: "t5", name: "Sehr hoch", riskLevel: 5, riskLabel: "Sehr hoch", riskRaw: "🔴🔴 5", reason: "Lange Begründung ".repeat(12), sortOrder: 5, sourceRowNumber: 24 },
    ],
    weights: [
      { id: "w1", area: "Strafrecht", metric: "Gewichtung", weightRaw: "🔴🔴", weightLevel: 2, trend: "Starker Fokus", sortOrder: 1, sourceRowNumber: 30 },
      { id: "w2", area: "BGB", metric: "Wahrscheinlichkeit", weightRaw: "🔴🔴🔴🔴🔴", weightLevel: 5, trend: null, sortOrder: 2, sourceRowNumber: 31 },
    ],
  },
};

function mockDetail(value: IhkDetail) {
  vi.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(value),
  } as Response);
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("IHK detail — Prüfungsschwerpunkte", () => {
  it("renders all four areas, main focus, every risk level and independent weights", async () => {
    mockDetail(detail);
    render(<IhkDetailPage params={{ id: "loc-1" }} />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Aachen" })).toBeInTheDocument());

    const heading = screen.getByRole("heading", { name: "Prüfungsschwerpunkte" });
    const section = heading.closest("section")!;
    expect(section).toBeTruthy();

    const mainList = within(section).getByRole("list", {
      name: "Hauptschwerpunkte der mündlichen Prüfung",
    });
    expect(within(mainList).getByText("RdöSuO")).toBeInTheDocument();
    expect(within(mainList).getByText("StGB/StPO")).toBeInTheDocument();

    const expected = [
      [1, "Sehr gering (1/5)"],
      [2, "Gering (2/5)"],
      [3, "Mittel (3/5)"],
      [4, "Hoch (4/5)"],
      [5, "Sehr hoch (5/5)"],
    ] as const;
    for (const [order, text] of expected) {
      const row = within(section).getByTestId(`focus-topic-${order}`);
      expect(within(row).getByText(text)).toBeInTheDocument();
      expect(row.querySelectorAll(".focus-scale__segment.is-filled")).toHaveLength(order);
      expect(row.querySelector(".focus-risk")).toHaveClass(`focus-risk--${order}`);
    }

    const shortReason = within(section).getByTestId("focus-topic-1");
    expect(within(shortReason).getByText("Kurze Begründung")).toBeInTheDocument();
    expect(within(shortReason).queryByText("Begründung anzeigen")).not.toBeInTheDocument();
    const longReason = within(section).getByTestId("focus-topic-5");
    expect(within(longReason).getByText("Begründung anzeigen")).toBeInTheDocument();

    const weight1 = within(section).getByTestId("focus-weight-1");
    expect(within(weight1).getByText("Gewichtung: Stufe 2/5")).toBeInTheDocument();
    expect(within(weight1).getByText("Starker Fokus")).toBeInTheDocument();
    expect(within(weight1).getByText("Original: 🔴🔴")).toBeInTheDocument();
    expect(weight1.querySelectorAll(".weight-scale__segment.is-filled")).toHaveLength(2);
    expect(weight1.querySelectorAll(".weight-scale__segment")).toHaveLength(5);

    const weight2 = within(section).getByTestId("focus-weight-2");
    expect(within(weight2).getByText("Wahrscheinlichkeit: Stufe 5/5")).toBeInTheDocument();
    expect(weight2.querySelectorAll(".weight-scale__segment.is-filled")).toHaveLength(5);

    const contact = screen.getByRole("heading", { name: "Kontakt" });
    expect(section.compareDocumentPosition(contact) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows explicit missing values and still renders the contact block", async () => {
    mockDetail({ ...detail, examFocus: null });
    render(<IhkDetailPage params={{ id: "loc-1" }} />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Aachen" })).toBeInTheDocument());
    const section = screen.getByRole("heading", { name: "Prüfungsschwerpunkte" }).closest("section")!;
    expect(within(section).getByText("Nicht hinterlegt.")).toBeInTheDocument();
    expect(within(section).getByText("Keine Themengebiete hinterlegt.")).toBeInTheDocument();
    expect(within(section).getByText("Keine Gewichtungsdaten hinterlegt.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Kontakt" })).toBeInTheDocument();
  });
});

describe("exam-focus display metadata", () => {
  it("maps every risk stage to a German label and its own colour class", () => {
    expect(riskMeta(1)).toMatchObject({ level: 1, label: "Sehr gering", className: "focus-risk--1" });
    expect(riskMeta(2)).toMatchObject({ level: 2, label: "Gering", className: "focus-risk--2" });
    expect(riskMeta(3)).toMatchObject({ level: 3, label: "Mittel", className: "focus-risk--3" });
    expect(riskMeta(4)).toMatchObject({ level: 4, label: "Hoch", className: "focus-risk--4" });
    expect(riskMeta(5)).toMatchObject({ level: 5, label: "Sehr hoch", className: "focus-risk--5" });
    expect(riskMeta(null)).toMatchObject({ level: null, label: "Nicht hinterlegt" });
  });

  it("labels the source metric without turning circles into percentages", () => {
    expect(weightMetricLabel("Gewichtung")).toBe("Gewichtung");
    expect(weightMetricLabel("Wahrscheinlichkeit")).toBe("Wahrscheinlichkeit");
  });

  it("defines all five risk colours in both themes and a separate weight colour", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../src/styles/globals.css"), "utf8");
    const root = css.slice(0, css.indexOf('[data-theme="dark"]'));
    const dark = css.slice(css.indexOf('[data-theme="dark"]'), css.indexOf(":root {", css.indexOf('[data-theme="dark"]')));
    for (let level = 1; level <= 5; level++) {
      expect(root).toContain(`--risk-${level}:`);
      expect(dark).toContain(`--risk-${level}:`);
    }
    expect(root).toContain("--weight-fill:");
    expect(dark).toContain("--weight-fill:");
  });
});
