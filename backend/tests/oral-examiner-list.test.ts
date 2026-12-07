// Examiner assignment on the completed-exam overview.
//
// The name is already persisted on OralExam.examiner. These tests pin the
// end-to-end path: create with an explicit examiner, persist it, expose it in
// the paginated completed list, fall back to null for historical rows, and keep
// detail/PDF working.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { setPrismaClient, disconnectPrisma } from "../src/db/prisma";
import { seedOralPool } from "../src/oral/seed";
import { bootstrapAdmin, createUser } from "../src/auth/service";
import { createApp } from "../src/api/app";

const TEST_TOKEN = "examiner-list-token-do-not-use-in-prod-0123456789";
const ADMIN_PW = "examiner-list-admin-passwort-123";
const EXAMINER_PW = "examiner-list-pruefer-passwort-456";

let dbPath: string;
let client: PrismaClient;
let app: ReturnType<typeof createApp>;
let examinerCookie: string;

interface ListItem {
  id: string;
  examiner: string | null;
  candidate: { name: string };
  status: string;
}

interface ListDto {
  data: ListItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

beforeAll(async () => {
  dbPath = path.join(os.tmpdir(), `ihk-examiner-list-test-${Date.now()}.db`);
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
  await seedOralPool(client);
  await bootstrapAdmin(client);
  app = createApp();

  await createUser(client, { username: "examiner-list", password: EXAMINER_PW, role: "examiner" });
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "examiner-list", password: EXAMINER_PW }),
  });
  expect(login.status).toBe(200);
  const cookie = (login.headers.get("set-cookie") ?? "").match(/ihk_session=([^;]+)/)![1];
  examinerCookie = `ihk_session=${cookie}`;
}, 120_000);

afterAll(async () => {
  await disconnectPrisma();
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  delete process.env.ADMIN_PASSWORD;
});

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function asExaminer(pathname: string, init: RequestInit = {}): Promise<Response> {
  return Promise.resolve(
    app.request(pathname, {
      ...init,
      headers: { cookie: examinerCookie, ...((init.headers as Record<string, string>) ?? {}) },
    }),
  );
}

async function createExam(candidateName: string, examiner: string): Promise<string> {
  const res = await asExaminer("/api/oral/exams", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ candidateName, examiner, status: "in_progress" }),
  });
  expect(res.status).toBe(201);
  return (await readJson<{ examId: string }>(res)).examId;
}

async function complete(examId: string): Promise<void> {
  const res = await asExaminer(`/api/oral/exams/${examId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "completed" }),
  });
  expect(res.status).toBe(200);
}

async function list(query = ""): Promise<ListDto> {
  const res = await asExaminer(`/api/oral/exams?status=completed${query}`);
  expect(res.status).toBe(200);
  return readJson<ListDto>(res);
}

describe("examiner on completed exams", () => {
  it("persists the assigned examiner and returns it in the completed list", async () => {
    const examId = await createExam("Prüfling Chris", "Chris B.");

    const detail = await asExaminer(`/api/oral/exams/${examId}`);
    expect(detail.status).toBe(200);
    expect((await readJson<{ examiner: string | null }>(detail)).examiner).toBe("Chris B.");

    const stored = await client.oralExam.findUnique({
      where: { id: examId },
      select: { examiner: true },
    });
    expect(stored!.examiner).toBe("Chris B.");

    await complete(examId);
    const completed = await list();
    const row = completed.data.find((e) => e.id === examId);
    expect(row).toBeTruthy();
    expect(row!.examiner).toBe("Chris B.");
  });

  it("keeps different examiners attached to their own exams", async () => {
    const chris = await createExam("Prüfling Chris 2", "Chris B.");
    const dejan = await createExam("Prüfling Dejan", "Dejan Popovic");
    await complete(chris);
    await complete(dejan);

    const completed = await list();
    expect(completed.data.find((e) => e.id === chris)!.examiner).toBe("Chris B.");
    expect(completed.data.find((e) => e.id === dejan)!.examiner).toBe("Dejan Popovic");
  });

  it("returns null for historical exams without a stored examiner", async () => {
    const candidate = await client.oralCandidate.create({ data: { name: "Historisch ohne Prüfer" } });
    const old = await client.oralExam.create({
      data: {
        candidateId: candidate.id,
        status: "completed",
        completedAt: new Date(),
        examDate: new Date(),
        examiner: null,
        scoringVersion: 2,
        percent: 50,
        result: "Bestanden",
      },
    });

    const completed = await list();
    expect(completed.data.find((e) => e.id === old.id)!.examiner).toBeNull();
  });

  it("keeps examiner assignments correct across pagination", async () => {
    const now = Date.now();
    for (let i = 1; i <= 10; i++) {
      const candidate = await client.oralCandidate.create({
        data: { name: `Pagination Prüfling ${String(i).padStart(2, "0")}` },
      });
      await client.oralExam.create({
        data: {
          candidateId: candidate.id,
          status: "completed",
          completedAt: new Date(now - i * 60_000),
          examiner: i % 2 === 0 ? "Chris B." : "Dejan Popovic",
          scoringVersion: 2,
          percent: 50,
          result: "Bestanden",
        },
      });
    }

    const page1 = await list("&page=1&limit=10");
    const page2 = await list("&page=2&limit=10");
    expect(page1.data).toHaveLength(10);
    expect(page2.data.length).toBeGreaterThan(0);

    for (const item of [...page1.data, ...page2.data]) {
      const stored = await client.oralExam.findUnique({
        where: { id: item.id },
        select: { examiner: true },
      });
      expect(item.examiner).toBe(stored!.examiner);
    }
  });

  it("keeps exam details and the PDF endpoint working", async () => {
    const examId = await createExam("Prüfling PDF", "Chris B.");
    await complete(examId);

    const detail = await asExaminer(`/api/oral/exams/${examId}`);
    expect(detail.status).toBe(200);
    const body = await readJson<{ examiner: string | null; items: unknown[] }>(detail);
    expect(body.examiner).toBe("Chris B.");
    expect(body.items).toHaveLength(15);

    const pdf = await asExaminer(`/api/oral/exams/${examId}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
  });
});
