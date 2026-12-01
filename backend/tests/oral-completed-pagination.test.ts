// Completed-exam pagination — API integration tests.
//
// The overview must show only completed exams, newest completion first, with a
// hard page size of 10. Running exams stay available through the `active`
// filter. Listing is read-only: it must not change stored exams or results.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { setPrismaClient, disconnectPrisma } from "../src/db/prisma";
import { bootstrapAdmin, createUser } from "../src/auth/service";
import { createApp } from "../src/api/app";

const TEST_TOKEN = "pagination-token-do-not-use-in-prod-0123456789ab";
const ADMIN_PW = "pagination-admin-passwort-123";
const EXAMINER_PW = "pagination-pruefer-passwort-456";

let dbPath: string;
let client: PrismaClient;
let app: ReturnType<typeof createApp>;

const completedIds: string[] = [];
const activeIds: string[] = [];

beforeAll(async () => {
  dbPath = path.join(os.tmpdir(), `ihk-pagination-test-${Date.now()}.db`);
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  process.env.DATABASE_URL = `file:${dbPath}?connection_limit=1`;
  process.env.ADMIN_TOKEN = TEST_TOKEN;
  process.env.ADMIN_PASSWORD = ADMIN_PW;
  execSync("npx prisma db push --skip-generate --force-reset --accept-data-loss", {
    cwd: path.resolve(__dirname, ".."),
    stdio: "ignore",
    env: { ...process.env },
  });
  client = new PrismaClient();
  setPrismaClient(client);
  await bootstrapAdmin(client);
  app = createApp();

  const now = Date.now();
  for (let i = 1; i <= 25; i++) {
    const candidate = await client.oralCandidate.create({
      data: { name: `Abgeschlossen ${String(i).padStart(2, "0")}` },
    });
    const exam = await client.oralExam.create({
      data: {
        candidateId: candidate.id,
        status: "completed",
        // Oldest first: i=1 is 29 minutes ago, i=25 is 5 minutes ago.
        completedAt: new Date(now - (30 - i) * 60_000),
        examDate: new Date(now - (30 - i) * 60_000),
        percent: 40 + i,
        result: i >= 10 ? "Bestanden" : "Nicht bestanden",
        scoringVersion: 2,
      },
    });
    completedIds.push(exam.id);
  }

  for (let i = 1; i <= 5; i++) {
    const candidate = await client.oralCandidate.create({
      data: { name: `Laufend ${String(i).padStart(2, "0")}` },
    });
    const exam = await client.oralExam.create({
      data: {
        candidateId: candidate.id,
        status: i % 2 === 0 ? "in_progress" : "draft",
        examDate: new Date(now - i * 60_000),
        scoringVersion: 2,
      },
    });
    activeIds.push(exam.id);
  }
}, 120_000);

afterAll(async () => {
  await disconnectPrisma();
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  delete process.env.ADMIN_PASSWORD;
});

interface ExamListItem {
  id: string;
  status: string;
  completedAt: string | null;
  percent: number;
  result: string | null;
  candidate: { name: string };
}

interface ListDto {
  data: ExamListItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function adminHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${TEST_TOKEN}` };
}

async function list(query = ""): Promise<ListDto> {
  const res = await app.request(`/api/oral/exams${query}`, { headers: adminHeaders() });
  expect(res.status).toBe(200);
  return readJson<ListDto>(res);
}

describe("GET /api/oral/exams?status=completed", () => {
  it("returns 10 completed exams, newest completion first", async () => {
    const page1 = await list("?status=completed");

    expect(page1.data).toHaveLength(10);
    expect(page1.pagination).toEqual({ page: 1, limit: 10, total: 25, totalPages: 3 });
    expect(page1.data.map((e) => e.candidate.name)).toEqual([
      "Abgeschlossen 25",
      "Abgeschlossen 24",
      "Abgeschlossen 23",
      "Abgeschlossen 22",
      "Abgeschlossen 21",
      "Abgeschlossen 20",
      "Abgeschlossen 19",
      "Abgeschlossen 18",
      "Abgeschlossen 17",
      "Abgeschlossen 16",
    ]);
    expect(page1.data.every((e) => e.status === "completed")).toBe(true);
    const timestamps = page1.data.map((e) => Date.parse(e.completedAt!));
    expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
  });

  it("page 2 returns the next 10 exams", async () => {
    const page2 = await list("?status=completed&page=2");

    expect(page2.pagination).toEqual({ page: 2, limit: 10, total: 25, totalPages: 3 });
    expect(page2.data.map((e) => e.candidate.name)).toEqual([
      "Abgeschlossen 15",
      "Abgeschlossen 14",
      "Abgeschlossen 13",
      "Abgeschlossen 12",
      "Abgeschlossen 11",
      "Abgeschlossen 10",
      "Abgeschlossen 09",
      "Abgeschlossen 08",
      "Abgeschlossen 07",
      "Abgeschlossen 06",
    ]);
  });

  it("the last page contains only the remaining exams", async () => {
    const page3 = await list("?status=completed&page=3");

    expect(page3.pagination).toEqual({ page: 3, limit: 10, total: 25, totalPages: 3 });
    expect(page3.data).toHaveLength(5);
    expect(page3.data.map((e) => e.candidate.name)).toEqual([
      "Abgeschlossen 05",
      "Abgeschlossen 04",
      "Abgeschlossen 03",
      "Abgeschlossen 02",
      "Abgeschlossen 01",
    ]);
  });

  it("defaults to 10 per page and clamps larger limits", async () => {
    const withoutLimit = await list("?status=completed");
    expect(withoutLimit.pagination.limit).toBe(10);

    const requested = await list("?status=completed&limit=50");
    expect(requested.pagination.limit).toBe(10);
    expect(requested.data).toHaveLength(10);

    const smaller = await list("?status=completed&limit=4");
    expect(smaller.pagination.limit).toBe(4);
    expect(smaller.data).toHaveLength(4);
  });

  it("active filter excludes every completed exam", async () => {
    const active = await list("?status=active");

    expect(active.pagination).toEqual({ page: 1, limit: 50, total: 5, totalPages: 1 });
    expect(active.data).toHaveLength(5);
    expect(active.data.every((e) => e.status !== "completed")).toBe(true);
    expect(active.data.map((e) => e.candidate.name)).not.toContain("Abgeschlossen 25");
  });

  it("keeps the previous all-exams behaviour when no status is given", async () => {
    const all = await list("");

    expect(all.pagination.total).toBe(30);
    expect(all.data.some((e) => e.status === "completed")).toBe(true);
    expect(all.data.some((e) => e.status !== "completed")).toBe(true);
  });

  it("rejects an unknown status filter", async () => {
    const res = await app.request("/api/oral/exams?status=deleted", {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(400);
  });

  it("keeps stored exams and results unchanged", async () => {
    const before = await client.oralExam.findUnique({
      where: { id: completedIds[0] },
    });
    await list("?status=completed");
    await list("?status=active");
    const after = await client.oralExam.findUnique({
      where: { id: completedIds[0] },
    });
    expect(after).toEqual(before);
  });
});

describe("permissions", () => {
  it("rejects anonymous callers and allows examiners to read the list", async () => {
    const anonymous = await app.request("/api/oral/exams?status=completed");
    expect(anonymous.status).toBe(401);

    await createUser(client, {
      username: "listenpruefer",
      password: EXAMINER_PW,
      role: "examiner",
    });
    const login = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "listenpruefer", password: EXAMINER_PW }),
    });
    expect(login.status).toBe(200);
    const cookie = (login.headers.get("set-cookie") ?? "").match(/ihk_session=([^;]+)/)![1];

    const res = await app.request("/api/oral/exams?status=completed", {
      headers: { cookie: `ihk_session=${cookie}` },
    });
    expect(res.status).toBe(200);
    const body = await readJson<ListDto>(res);
    expect(body.pagination.total).toBe(25);
    expect(body.data).toHaveLength(10);
  });
});

describe("pagination after status changes and deletes", () => {
  it("moves an exam to the completed list when its status changes", async () => {
    const beforeCompleted = await list("?status=completed");
    const beforeActive = await list("?status=active");

    const res = await app.request(`/api/oral/exams/${activeIds[0]}`, {
      method: "PATCH",
      headers: { ...adminHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ status: "completed" }),
    });
    expect(res.status).toBe(200);

    const afterCompleted = await list("?status=completed");
    const afterActive = await list("?status=active");
    expect(afterCompleted.pagination.total).toBe(beforeCompleted.pagination.total + 1);
    expect(afterCompleted.pagination.totalPages).toBe(3);
    expect(afterCompleted.data[0].id).toBe(activeIds[0]);
    expect(afterActive.pagination.total).toBe(beforeActive.pagination.total - 1);
    expect(afterActive.data.some((e) => e.id === activeIds[0])).toBe(false);
  });

  it("keeps totals and page count consistent after deleting the oldest exams", async () => {
    // 26 completed after the status change; remove the 6 oldest.
    for (const id of completedIds.slice(0, 6)) {
      const res = await app.request(`/api/oral/exams/${id}?confirm=true`, {
        method: "DELETE",
        headers: adminHeaders(),
      });
      expect(res.status).toBe(200);
    }

    const page3 = await list("?status=completed&page=3");
    expect(page3.data).toHaveLength(0);
    expect(page3.pagination.total).toBe(20);
    expect(page3.pagination.totalPages).toBe(2);

    const page2 = await list("?status=completed&page=2");
    expect(page2.data).toHaveLength(10);
    expect(page2.pagination.total).toBe(20);
    expect(page2.pagination.totalPages).toBe(2);

    const page1 = await list("?status=completed&page=1");
    expect(page1.data).toHaveLength(10);
    expect(page1.pagination.total).toBe(20);
  });
});
