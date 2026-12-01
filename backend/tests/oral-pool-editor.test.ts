// Oral question editor: admin-only CRUD on the existing OralQuestion pool.
//
// The tests run against the real Hono app on an isolated SQLite database, so
// the central access gate, the route-level requireAdmin guards, Prisma and the
// existing exam-snapshot behaviour are all exercised end to end.
//
// Integrity focus: creating/editing a pool question must never renumber or
// overwrite existing rows, and must never alter a historical exam snapshot.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { setPrismaClient, disconnectPrisma } from "../src/db/prisma";
import { seedOralPool } from "../src/oral/seed";
import { createApp } from "../src/api/app";
import { makeRequester } from "./helpers/request";
import { hashPassword } from "../src/auth/passwords";
import { SESSION_COOKIE } from "../src/auth/service";

const TEST_TOKEN = "pool-editor-token-do-not-use-in-prod-0123456789abcdef";
const ADMIN_PW = "pool-admin-passwort-123";
const EXAMINER_PW = "pool-pruefer-passwort-456";

let dbPath: string;
let client: PrismaClient;
let app: ReturnType<typeof createApp>;
let req: (path: string, init?: RequestInit) => Promise<Response>;
let examinerCookie: string;
let adminCookie: string;

beforeAll(async () => {
  dbPath = path.join(os.tmpdir(), `ihk-oral-pool-editor-${Date.now()}.db`);
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  process.env.DATABASE_URL = `file:${dbPath}?connection_limit=1`;
  process.env.ADMIN_TOKEN = TEST_TOKEN;
  execSync("npx prisma db push --skip-generate --force-reset --accept-data-loss", {
    cwd: path.resolve(__dirname, ".."),
    stdio: "ignore",
    env: { ...process.env },
  });
  client = new PrismaClient();
  setPrismaClient(client);
  await seedOralPool(client);

  app = createApp();
  req = makeRequester(app, TEST_TOKEN);

  await client.user.create({
    data: {
      username: "pool-admin",
      passwordHash: await hashPassword(ADMIN_PW),
      role: "admin",
    },
  });
  await client.user.create({
    data: {
      username: "pool-examiner",
      passwordHash: await hashPassword(EXAMINER_PW),
      role: "examiner",
    },
  });
  adminCookie = await login("pool-admin", ADMIN_PW);
  examinerCookie = await login("pool-examiner", EXAMINER_PW);
}, 180_000);

afterAll(async () => {
  await disconnectPrisma();
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
});

async function login(username: string, password: string): Promise<string> {
  const res = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  expect(match).toBeTruthy();
  return `${SESSION_COOKIE}=${match![1]}`;
}

function asUser(cookie: string, pathname: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set("cookie", cookie);
  return app.request(pathname, { ...init, headers });
}

interface ApiQuestion {
  id: string;
  excelId: string;
  themeId: string;
  nr: number | null;
  source: string | null;
  question: string;
  answer: string | null;
  checked: string | null;
}

interface ApiError {
  error: string;
}

interface PoolBody {
  data: ApiQuestion[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function firstTheme() {
  const theme = await client.oralTheme.findFirst({ orderBy: { orderKey: "asc" } });
  expect(theme).toBeTruthy();
  return theme!;
}

async function createQuestion(
  themeId: string,
  question: string,
  answer: string,
): Promise<ApiQuestion> {
  const res = await req(
    "/api/oral/pool",
    jsonInit("POST", { themeId, question, answer }),
  );
  expect(res.status).toBe(201);
  return readJson<ApiQuestion>(res);
}

describe("POST /api/oral/pool — create", () => {
  it("creates a manual question with a unique MAN- id and the next nr", async () => {
    const theme = await firstTheme();
    const before = await client.oralQuestion.count();
    const maxBefore = await client.oralQuestion.aggregate({
      where: { themeId: theme.id },
      _max: { nr: true },
    });

    const created = await createQuestion(
      theme.id,
      "Was ist die Bedeutung der Jedermannsrechte?",
      "Notwehr, Notstand, Selbsthilfe und Festnahme.",
    );

    expect(created.id).toBeTruthy();
    expect(created.excelId.startsWith("MAN-")).toBe(true);
    expect(created.themeId).toBe(theme.id);
    expect(created.question).toBe("Was ist die Bedeutung der Jedermannsrechte?");
    expect(created.answer).toBe("Notwehr, Notstand, Selbsthilfe und Festnahme.");
    // A manual question has no Excel provenance.
    expect(created.source).toBeNull();
    expect(created.checked).toBeNull();
    expect(created.nr).toBe((maxBefore._max.nr ?? 0) + 1);
    expect(await client.oralQuestion.count()).toBe(before + 1);

    const stored = await client.oralQuestion.findUnique({ where: { id: created.id } });
    expect(stored).toBeTruthy();
    expect(stored!.excelId).toBe(created.excelId);
  });

  it("rejects a question without question text", async () => {
    const theme = await firstTheme();
    const res = await req(
      "/api/oral/pool",
      jsonInit("POST", { themeId: theme.id, question: "   ", answer: "Antwort" }),
    );
    expect(res.status).toBe(400);
    expect((await readJson<ApiError>(res)).error).toBe("question is required");
  });

  it("rejects a question without an answer", async () => {
    const theme = await firstTheme();
    const res = await req(
      "/api/oral/pool",
      jsonInit("POST", { themeId: theme.id, question: "Frage?", answer: "" }),
    );
    expect(res.status).toBe(400);
    expect((await readJson<ApiError>(res)).error).toBe("answer is required");
  });

  it("rejects a missing/unknown theme", async () => {
    const before = await client.oralQuestion.count();
    const missing = await req(
      "/api/oral/pool",
      jsonInit("POST", { question: "Frage?", answer: "Antwort" }),
    );
    expect(missing.status).toBe(400);

    const unknown = await req(
      "/api/oral/pool",
      jsonInit("POST", { themeId: "does-not-exist", question: "Frage?", answer: "Antwort" }),
    );
    expect(unknown.status).toBe(400);
    expect((await readJson<ApiError>(unknown)).error).toBe("unknown themeId");
    expect(await client.oralQuestion.count()).toBe(before);
  });

  it("never collides with an existing excelId", async () => {
    const theme = await firstTheme();
    const existing = new Set(
      (await client.oralQuestion.findMany({ select: { excelId: true } })).map((q) => q.excelId),
    );

    const a = await createQuestion(theme.id, "Erste manuelle Frage?", "Antwort A");
    const b = await createQuestion(theme.id, "Zweite manuelle Frage?", "Antwort B");

    expect(a.excelId).not.toBe(b.excelId);
    expect(existing.has(a.excelId)).toBe(false);
    expect(existing.has(b.excelId)).toBe(false);
    expect(
      await client.oralQuestion.count({ where: { excelId: a.excelId } }),
    ).toBe(1);
  });

  it("does not modify any pre-existing question", async () => {
    const theme = await firstTheme();
    const before = await client.oralQuestion.findMany({
      where: { excelId: { not: { startsWith: "MAN-" } } },
      orderBy: { excelId: "asc" },
    });

    await createQuestion(theme.id, "Noch eine manuelle Frage?", "Antwort");

    const after = await client.oralQuestion.findMany({
      where: { excelId: { not: { startsWith: "MAN-" } } },
      orderBy: { excelId: "asc" },
    });
    expect(after).toEqual(before);
  });
});

describe("PATCH /api/oral/pool/:id — edit", () => {
  it("updates only themeId, question and answer", async () => {
    const themes = await client.oralTheme.findMany({ orderBy: { orderKey: "asc" } });
    const source = await client.oralQuestion.findFirst({
      where: { source: { not: null } },
      orderBy: { excelId: "asc" },
    });
    expect(source).toBeTruthy();
    const otherTheme = themes.find((t) => t.id !== source!.themeId)!;

    const res = await req(
      `/api/oral/pool/${source!.id}`,
      jsonInit("PATCH", {
        themeId: otherTheme.id,
        question: "Bearbeitete Frage?",
        answer: "Bearbeitete Musterantwort.",
      }),
    );
    expect(res.status).toBe(200);
    const body = await readJson<ApiQuestion>(res);
    expect(body.question).toBe("Bearbeitete Frage?");
    expect(body.answer).toBe("Bearbeitete Musterantwort.");
    expect(body.themeId).toBe(otherTheme.id);

    const stored = await client.oralQuestion.findUnique({ where: { id: source!.id } });
    expect(stored!.excelId).toBe(source!.excelId); // never changes
    expect(stored!.nr).toBe(source!.nr); // not renumbered
    expect(stored!.source).toBe(source!.source); // provenance preserved
    expect(stored!.checked).toBe(source!.checked);
    expect(stored!.question).toBe("Bearbeitete Frage?");
    expect(stored!.answer).toBe("Bearbeitete Musterantwort.");
  });

  it("returns 404 for an unknown question id", async () => {
    const theme = await firstTheme();
    const res = await req(
      "/api/oral/pool/unknown-question-id",
      jsonInit("PATCH", { themeId: theme.id, question: "Frage?", answer: "Antwort" }),
    );
    expect(res.status).toBe(404);
    expect((await readJson<ApiError>(res)).error).toBe("question not found");
  });

  it("rejects empty question or answer and an unknown theme", async () => {
    const theme = await firstTheme();
    const question = await client.oralQuestion.findFirst({ orderBy: { excelId: "asc" } });
    const id = question!.id;
    const original = { question: question!.question, answer: question!.answer };

    const noQuestion = await req(
      `/api/oral/pool/${id}`,
      jsonInit("PATCH", { themeId: theme.id, question: "", answer: "Antwort" }),
    );
    expect(noQuestion.status).toBe(400);

    const noAnswer = await req(
      `/api/oral/pool/${id}`,
      jsonInit("PATCH", { themeId: theme.id, question: "Frage?", answer: " " }),
    );
    expect(noAnswer.status).toBe(400);

    const badTheme = await req(
      `/api/oral/pool/${id}`,
      jsonInit("PATCH", { themeId: "nope", question: "Frage?", answer: "Antwort" }),
    );
    expect(badTheme.status).toBe(400);

    const stored = await client.oralQuestion.findUnique({ where: { id } });
    expect(stored!.question).toBe(original.question);
    expect(stored!.answer).toBe(original.answer);
  });
});

describe("pool search and theme filter", () => {
  it("searches question, answer and excelId text", async () => {
    const theme = await firstTheme();
    const created = await createQuestion(
      theme.id,
      "Welche Voraussetzungen gelten für die Festnahme?",
      "Ein einzigartiges Suchwort: Zedernholz.",
    );

    const byQuestion = await req("/api/oral/pool?q=Festnahme&limit=200");
    expect(byQuestion.status).toBe(200);
    const questionBody = await readJson<PoolBody>(byQuestion);
    expect(questionBody.data.some((q: { id: string }) => q.id === created.id)).toBe(true);

    const byAnswer = await req("/api/oral/pool?q=Zedernholz&limit=200");
    const answerBody = await readJson<PoolBody>(byAnswer);
    expect(answerBody.data).toHaveLength(1);
    expect(answerBody.data[0].id).toBe(created.id);
    expect(answerBody.pagination.total).toBe(1);

    const byId = await req(`/api/oral/pool?q=${encodeURIComponent(created.excelId)}&limit=10`);
    const idBody = await readJson<PoolBody>(byId);
    expect(idBody.data).toHaveLength(1);
    expect(idBody.data[0].id).toBe(created.id);
  });

  it("filters by theme and keeps pagination totals in sync", async () => {
    const themes = await client.oralTheme.findMany({ orderBy: { orderKey: "asc" } });
    const theme = themes[1];
    const total = await client.oralQuestion.count({ where: { themeId: theme.id } });

    const res = await req(`/api/oral/pool?themeId=${theme.id}&page=1&limit=10`);
    expect(res.status).toBe(200);
    const body = await readJson<PoolBody>(res);
    expect(body.pagination.total).toBe(total);
    expect(body.pagination.totalPages).toBe(Math.ceil(total / 10));
    expect(body.data).toHaveLength(Math.min(10, total));
    expect(body.data.every((q: { themeId: string }) => q.themeId === theme.id)).toBe(true);
  });

  it("leaves the unfiltered listing unchanged", async () => {
    const res = await req("/api/oral/pool?page=1&limit=5");
    const body = await readJson<PoolBody>(res);
    expect(body.data).toHaveLength(5);
    expect(body.pagination.total).toBe(await client.oralQuestion.count());
  });
});

describe("authorization", () => {
  it("lets an admin create and edit (real admin session)", async () => {
    const theme = await firstTheme();
    const create = await asUser(
      adminCookie,
      "/api/oral/pool",
      jsonInit("POST", {
        themeId: theme.id,
        question: "Admin-Session-Frage?",
        answer: "Admin-Session-Antwort.",
      }),
    );
    expect(create.status).toBe(201);
    const created = await readJson<ApiQuestion>(create);

    const patch = await asUser(
      adminCookie,
      `/api/oral/pool/${created.id}`,
      jsonInit("PATCH", {
        themeId: theme.id,
        question: "Admin-Session-Frage bearbeitet?",
        answer: "Admin-Session-Antwort bearbeitet.",
      }),
    );
    expect(patch.status).toBe(200);
  });

  it("lets an examiner read the pool but not write to it", async () => {
    const theme = await firstTheme();
    const question = await client.oralQuestion.findFirst({ orderBy: { excelId: "asc" } });
    const beforeCount = await client.oralQuestion.count();
    const beforeText = question!.question;

    const read = await asUser(examinerCookie, "/api/oral/pool?limit=5");
    expect(read.status).toBe(200);

    const create = await asUser(
      examinerCookie,
      "/api/oral/pool",
      jsonInit("POST", {
        themeId: theme.id,
        question: "Prüfer darf das nicht?",
        answer: "Nein.",
      }),
    );
    expect(create.status).toBe(403);

    const patch = await asUser(
      examinerCookie,
      `/api/oral/pool/${question!.id}`,
      jsonInit("PATCH", {
        themeId: theme.id,
        question: "Prüfer darf das auch nicht?",
        answer: "Nein.",
      }),
    );
    expect(patch.status).toBe(403);

    expect(await client.oralQuestion.count()).toBe(beforeCount);
    const stored = await client.oralQuestion.findUnique({ where: { id: question!.id } });
    expect(stored!.question).toBe(beforeText);
  });

  it("rejects anonymous writes with 401", async () => {
    const theme = await firstTheme();
    const res = await app.request(
      "/api/oral/pool",
      jsonInit("POST", { themeId: theme.id, question: "Frage?", answer: "Antwort" }),
    );
    expect(res.status).toBe(401);
  });
});

describe("exam snapshot integrity", () => {
  it("keeps historical exam question/answer text after a pool edit", async () => {
    const examRes = await req(
      "/api/oral/exams",
      jsonInit("POST", { candidateName: "Snapshot Prüfling", status: "in_progress" }),
    );
    expect(examRes.status).toBe(201);
    const { examId } = await readJson<{ examId: string }>(examRes);

    const examBefore = await client.oralExam.findUnique({
      where: { id: examId },
      include: { items: { orderBy: { orderKey: "asc" } } },
    });
    const item = examBefore!.items[0];
    const snapshotBefore = {
      questionText: item.questionText,
      answerText: item.answerText,
      weight: item.weight,
      percent: examBefore!.percent,
      result: examBefore!.result,
    };
    const poolQuestion = await client.oralQuestion.findUnique({
      where: { id: item.questionId },
    });

    const patch = await req(
      `/api/oral/pool/${item.questionId}`,
      jsonInit("PATCH", {
        themeId: poolQuestion!.themeId,
        question: "Nachträglich geänderter Pooltext?",
        answer: "Nachträglich geänderte Poolantwort.",
      }),
    );
    expect(patch.status).toBe(200);

    const examAfter = await client.oralExam.findUnique({
      where: { id: examId },
      include: { items: { orderBy: { orderKey: "asc" } } },
    });
    const itemAfter = examAfter!.items.find((i) => i.id === item.id)!;
    expect(itemAfter.questionText).toBe(snapshotBefore.questionText);
    expect(itemAfter.answerText).toBe(snapshotBefore.answerText);
    expect(itemAfter.weight).toBe(snapshotBefore.weight);
    expect(examAfter!.percent).toBe(snapshotBefore.percent);
    expect(examAfter!.result).toBe(snapshotBefore.result);

    // The API resolves the snapshot, so the client never sees the new text in
    // the historical exam.
    const detail = await req(`/api/oral/exams/${examId}`);
    const detailBody = await readJson<{
      items: Array<{ id: string; question: { question: string; answer: string | null } }>;
    }>(detail);
    const apiItem = detailBody.items.find((i) => i.id === item.id)!;
    expect(apiItem.question.question).toBe(snapshotBefore.questionText);
    expect(apiItem.question.answer).toBe(snapshotBefore.answerText);
  });

  it("does not touch any other exam row when a question is edited", async () => {
    const examsBefore = await client.oralExam.findMany({ orderBy: { id: "asc" } });
    const itemsBefore = await client.oralExamQuestion.findMany({ orderBy: { id: "asc" } });
    const theme = await firstTheme();
    const question = await client.oralQuestion.findFirst({ orderBy: { excelId: "asc" } });

    const res = await req(
      `/api/oral/pool/${question!.id}`,
      jsonInit("PATCH", {
        themeId: theme.id,
        question: "Weitere Bearbeitung?",
        answer: "Weitere Antwort.",
      }),
    );
    expect(res.status).toBe(200);

    expect(await client.oralExam.findMany({ orderBy: { id: "asc" } })).toEqual(examsBefore);
    expect(await client.oralExamQuestion.findMany({ orderBy: { id: "asc" } })).toEqual(
      itemsBefore,
    );
  });
});
