// Absolute 15-minute timer for oral exams.
//
// Timing must be persisted when the exam actually starts (in_progress), must
// not restart on a later request, and must remain a read-only fallback for
// historical in-progress rows. The timer must never affect scoring/completion.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { setPrismaClient, disconnectPrisma } from "../src/db/prisma";
import { seedOralPool } from "../src/oral/seed";
import { bootstrapAdmin } from "../src/auth/service";
import { ORAL_EXAM_DURATION_MS } from "../src/oral/timer";
import { createApp } from "../src/api/app";

const TEST_TOKEN = "timer-token-do-not-use-in-prod-0123456789abcdef";
const ADMIN_PW = "timer-admin-passwort-123";

let dbPath: string;
let client: PrismaClient;
let app: ReturnType<typeof createApp>;

interface ExamDto {
  id: string;
  status: string;
  startedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  items: Array<{ orderKey: number }>;
}

interface ListDto {
  data: ExamDto[];
}

beforeAll(async () => {
  dbPath = path.join(os.tmpdir(), `ihk-timer-test-${Date.now()}.db`);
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
}, 120_000);

afterAll(async () => {
  await disconnectPrisma();
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  delete process.env.ADMIN_PASSWORD;
});

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function headers(): Record<string, string> {
  return { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" };
}

async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: { ...headers(), ...((init.headers as Record<string, string>) ?? {}) },
  });
}

async function create(name: string, status: "draft" | "in_progress"): Promise<string> {
  const res = await api("/api/oral/exams", {
    method: "POST",
    body: JSON.stringify({ candidateName: name, status, examiner: "Timer Prüfer" }),
  });
  expect(res.status).toBe(201);
  return (await readJson<{ examId: string }>(res)).examId;
}

async function detail(examId: string): Promise<ExamDto> {
  const res = await api(`/api/oral/exams/${examId}`);
  expect(res.status).toBe(200);
  return readJson<ExamDto>(res);
}

function expectDuration(exam: ExamDto): void {
  expect(exam.startedAt).toBeTruthy();
  expect(exam.expiresAt).toBeTruthy();
  expect(Date.parse(exam.expiresAt!) - Date.parse(exam.startedAt!)).toBe(ORAL_EXAM_DURATION_MS);
}

describe("oral exam timer", () => {
  it("starts at 15 minutes when an exam is created in progress", async () => {
    const examId = await create("Timer Start", "in_progress");
    const exam = await detail(examId);

    expect(exam.status).toBe("in_progress");
    expectDuration(exam);
    const stored = await client.oralExam.findUnique({ where: { id: examId } });
    expect(stored!.startedAt!.toISOString()).toBe(exam.startedAt);
    expect(stored!.expiresAt!.toISOString()).toBe(exam.expiresAt);
  });

  it("does not start a draft exam and starts it on the first transition", async () => {
    const examId = await create("Timer Draft", "draft");
    const draft = await detail(examId);
    expect(draft.startedAt).toBeNull();
    expect(draft.expiresAt).toBeNull();

    const start = await api(`/api/oral/exams/${examId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "in_progress" }),
    });
    expect(start.status).toBe(200);
    const started = await detail(examId);
    expectDuration(started);

    // A second PATCH must not reset the already running clock.
    const again = await api(`/api/oral/exams/${examId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "in_progress", examiner: "Timer Prüfer" }),
    });
    expect(again.status).toBe(200);
    const unchanged = await detail(examId);
    expect(unchanged.startedAt).toBe(started.startedAt);
    expect(unchanged.expiresAt).toBe(started.expiresAt);
  });

  it("starts the clock when the first rating moves a draft to in_progress", async () => {
    const examId = await create("Timer Rating", "draft");
    const res = await api(`/api/oral/exams/${examId}/questions/1`, {
      method: "PATCH",
      body: JSON.stringify({ rating: "richtig" }),
    });
    expect(res.status).toBe(200);

    const exam = await detail(examId);
    expect(exam.status).toBe("in_progress");
    expectDuration(exam);
  });

  it("keeps independent timestamps for two running exams", async () => {
    const first = await create("Timer Eins", "in_progress");
    const second = await create("Timer Zwei", "in_progress");
    const firstDetail = await detail(first);
    const secondDetail = await detail(second);

    expectDuration(firstDetail);
    expectDuration(secondDetail);
    expect(firstDetail.id).not.toBe(secondDetail.id);
    expect(firstDetail.expiresAt).not.toBe(secondDetail.expiresAt);
  });

  it("derives a stable fallback for historical in-progress rows", async () => {
    const candidate = await client.oralCandidate.create({ data: { name: "Timer Historisch" } });
    const createdAt = new Date(Date.now() - 10 * 60_000);
    const old = await client.oralExam.create({
      data: {
        candidateId: candidate.id,
        status: "in_progress",
        createdAt,
        startedAt: null,
        expiresAt: null,
        scoringVersion: 2,
      },
    });

    const exam = await detail(old.id);
    expect(exam.startedAt).toBe(createdAt.toISOString());
    expect(exam.expiresAt).toBe(new Date(createdAt.getTime() + ORAL_EXAM_DURATION_MS).toISOString());
    expectDuration(exam);

    const list = await api("/api/oral/exams?status=active&limit=50");
    expect(list.status).toBe(200);
    const rows = (await readJson<ListDto>(list)).data;
    const row = rows.find((e) => e.id === old.id)!;
    expect(row.startedAt).toBe(exam.startedAt);
    expect(row.expiresAt).toBe(exam.expiresAt);
  });

  it("does not auto-complete an expired exam and leaves manual completion working", async () => {
    const examId = await create("Timer Abgelaufen", "in_progress");
    const past = new Date(Date.now() - 60_000);
    await client.oralExam.update({
      where: { id: examId },
      data: { startedAt: new Date(past.getTime() - ORAL_EXAM_DURATION_MS), expiresAt: past },
    });

    const expired = await detail(examId);
    expect(expired.status).toBe("in_progress");
    expect(Date.parse(expired.expiresAt!)).toBeLessThan(Date.now());

    const complete = await api(`/api/oral/exams/${examId}/complete`, { method: "POST" });
    expect(complete.status).toBe(200);
    const completed = await detail(examId);
    expect(completed.status).toBe("completed");

    const pdf = await api(`/api/oral/exams/${examId}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
  });
});
