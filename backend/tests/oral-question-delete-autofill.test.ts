// Question deletion/archiving + automatic examiner name.
//
// Runs against the real Hono app and an isolated SQLite database, so the
// central access gate, the requireAdmin guard, Prisma, the seeder and the
// historical-exam snapshot path are exercised end to end.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { setPrismaClient, disconnectPrisma } from "../src/db/prisma";
import { seedOralPool, ensureOralPoolSeeded, isSeedQuestion } from "../src/oral/seed";
import { createExam, completeExam, rateQuestion } from "../src/oral/service";
import { defaultExaminerName, ADMIN_DEFAULT_EXAMINER_NAME, FALLBACK_EXAMINER_NAME } from "../src/oral/examiner-name";
import { ORAL_MAIN_THEME_NAMES } from "../src/oral/themes";
import { createApp } from "../src/api/app";
import { makeRequester } from "./helpers/request";
import { hashPassword } from "../src/auth/passwords";
import { SESSION_COOKIE } from "../src/auth/service";

const TEST_TOKEN = "question-delete-autofill-token-do-not-use-in-prod";
const ADMIN_PW = "delete-admin-passwort-123";
const EXAMINER_A_PW = "delete-pruefer-a-passwort-456";
const EXAMINER_B_PW = "delete-pruefer-b-passwort-789";

let dbPath: string;
let client: PrismaClient;
let app: ReturnType<typeof createApp>;
let req: (path: string, init?: RequestInit) => Promise<Response>;
let adminCookie: string;
let examinerACookie: string;
let examinerBCookie: string;

beforeAll(async () => {
  dbPath = path.join(os.tmpdir(), `ihk-question-delete-autofill-${Date.now()}.db`);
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

  await client.user.createMany({
    data: [
      { username: "delete-admin", passwordHash: await hashPassword(ADMIN_PW), role: "admin" },
      { username: "delete-examiner-a", passwordHash: await hashPassword(EXAMINER_A_PW), role: "examiner" },
      { username: "delete-examiner-b", passwordHash: await hashPassword(EXAMINER_B_PW), role: "examiner" },
    ],
  });
  adminCookie = await login("delete-admin", ADMIN_PW);
  examinerACookie = await login("delete-examiner-a", EXAMINER_A_PW);
  examinerBCookie = await login("delete-examiner-b", EXAMINER_B_PW);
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

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function firstTheme() {
  const theme = await client.oralTheme.findFirst({ orderBy: { orderKey: "asc" } });
  expect(theme).toBeTruthy();
  return theme!;
}

async function createManualQuestion(question: string, answer = "Antwort"): Promise<{ id: string; excelId: string }> {
  const theme = await firstTheme();
  const res = await asUser(
    adminCookie,
    "/api/oral/pool",
    jsonInit("POST", { themeId: theme.id, question, answer }),
  );
  expect(res.status).toBe(201);
  return readJson<{ id: string; excelId: string }>(res);
}

async function createExamViaApi(
  cookie: string,
  candidateName: string,
  examiner?: string,
): Promise<{ examId: string }> {
  const res = await asUser(
    cookie,
    "/api/oral/exams",
    jsonInit("POST", {
      candidateName,
      status: "in_progress",
      ...(examiner === undefined ? {} : { examiner }),
    }),
  );
  expect(res.status).toBe(201);
  return readJson<{ examId: string }>(res);
}

interface ExamItem {
  questionId: string;
  orderKey: number;
  question: { excelId: string; question: string; answer: string | null };
}

interface ExamDetail {
  id: string;
  examiner: string | null;
  status: string;
  percent: number;
  result: string | null;
  items: ExamItem[];
}

function extractPdfText(pdf: Buffer): string {
  const latin = pdf.toString("latin1");
  const out: string[] = [];
  const re = /\((?:\\.|[^\\()])*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(latin)) !== null) {
    const raw = m[0].slice(1, -1);
    let s = "";
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== "\\") {
        s += raw[i];
        continue;
      }
      const next = raw[++i];
      if (next === "n") s += "\n";
      else if (next === "r") s += "\r";
      else if (next === "t") s += "\t";
      else if (next === "b") s += "\b";
      else if (next === "f") s += "\f";
      else if (next === "(" || next === ")" || next === "\\") s += next;
      else if (next >= "0" && next <= "7") {
        let oct = next;
        for (let j = 0; j < 2 && raw[i + 1] >= "0" && raw[i + 1] <= "7"; j++) {
          oct += raw[++i];
        }
        s += String.fromCharCode(parseInt(oct, 8));
      } else {
        s += next;
      }
    }
    out.push(s);
  }
  return out.join("\n");
}

describe("DELETE /api/oral/pool/:id", () => {
  it("lets an admin physically delete an unlinked manual question", async () => {
    const created = await createManualQuestion("Diese Frage wird vollständig gelöscht?");
    const before = await client.oralQuestion.count();

    const res = await asUser(adminCookie, `/api/oral/pool/${created.id}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    const body = await readJson<{ ok: true; id: string; archived: boolean; deleted: boolean }>(res);
    expect(body).toEqual({ ok: true, id: created.id, archived: false, deleted: true });
    expect(await client.oralQuestion.count()).toBe(before - 1);
    expect(await client.oralQuestion.findUnique({ where: { id: created.id } })).toBeNull();
  });

  it("refuses an examiner and an anonymous caller", async () => {
    const created = await createManualQuestion("Prüfer darf diese Frage nicht löschen?");

    const examiner = await asUser(examinerACookie, `/api/oral/pool/${created.id}`, {
      method: "DELETE",
    });
    expect(examiner.status).toBe(403);

    const anonymous = await app.request(`/api/oral/pool/${created.id}`, { method: "DELETE" });
    expect(anonymous.status).toBe(401);

    expect(await client.oralQuestion.findUnique({ where: { id: created.id } })).toBeTruthy();
  });

  it("returns 404 for an unknown question", async () => {
    const res = await asUser(adminCookie, "/api/oral/pool/does-not-exist", { method: "DELETE" });
    expect(res.status).toBe(404);
    expect((await readJson<{ error: string }>(res)).error).toBe("question not found");
  });

  it("archives an unlinked seed question instead of resurrecting it", async () => {
    const seedQuestion = await client.oralQuestion.findFirst({
      where: {
        active: true,
        examItems: { none: {} },
        excelId: { not: { startsWith: "MAN-" } },
      },
      orderBy: { excelId: "asc" },
    });
    expect(seedQuestion).toBeTruthy();
    expect(isSeedQuestion(seedQuestion!.excelId)).toBe(true);
    const before = await client.oralQuestion.count();

    const res = await asUser(adminCookie, `/api/oral/pool/${seedQuestion!.id}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(200);
    const body = await readJson<{ archived: boolean; deleted: boolean }>(res);
    expect(body).toEqual({ ok: true, id: seedQuestion!.id, archived: true, deleted: false });

    const stored = await client.oralQuestion.findUnique({ where: { id: seedQuestion!.id } });
    expect(stored).toBeTruthy();
    expect(stored!.active).toBe(false);
    expect(stored!.question).toBe(seedQuestion!.question);
    expect(await client.oralQuestion.count()).toBe(before);

    // The editor's pool list hides archived rows.
    const list = await asUser(adminCookie, "/api/oral/pool?limit=1000");
    const listed = await readJson<{ data: Array<{ id: string }> }>(list);
    expect(listed.data.some((q) => q.id === seedQuestion!.id)).toBe(false);

    // The seeder must not flip it back to active.
    await ensureOralPoolSeeded(client);
    const afterSeed = await client.oralQuestion.findUnique({ where: { id: seedQuestion!.id } });
    expect(afterSeed!.active).toBe(false);
    expect(await client.oralQuestion.count()).toBe(before);
  });

  it("does not resurrect a deleted manual question through the seeder", async () => {
    const created = await createManualQuestion("Manuell gelöscht und nicht wiederherstellen?");
    const del = await asUser(adminCookie, `/api/oral/pool/${created.id}`, { method: "DELETE" });
    expect(del.status).toBe(200);

    await ensureOralPoolSeeded(client);
    expect(
      await client.oralQuestion.findUnique({ where: { excelId: created.excelId } }),
    ).toBeNull();
  });

  it("archives a question used by an exam and keeps the historical exam unchanged", async () => {
    const created = await createExamViaApi(adminCookie, "Historie Prüfling");
    const before = await readJson<ExamDetail>(
      await asUser(adminCookie, `/api/oral/exams/${created.examId}`),
    );
    const item = before.items[0];
    expect(item).toBeTruthy();
    const storedQuestion = await client.oralQuestion.findUnique({ where: { id: item.questionId } });
    expect(storedQuestion).toBeTruthy();
    const originalQuestion = storedQuestion!.question;
    const originalAnswer = storedQuestion!.answer;

    await rateQuestion(client, created.examId, item.orderKey, { rating: "richtig" });
    await completeExam(client, created.examId);
    const completed = await readJson<ExamDetail>(
      await asUser(adminCookie, `/api/oral/exams/${created.examId}`),
    );

    const res = await asUser(adminCookie, `/api/oral/pool/${item.questionId}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(200);
    const body = await readJson<{ archived: boolean; deleted: boolean }>(res);
    expect(body.archived).toBe(true);
    expect(body.deleted).toBe(false);

    const after = await readJson<ExamDetail>(
      await asUser(adminCookie, `/api/oral/exams/${created.examId}`),
    );
    expect(after.items.map((i) => i.questionId)).toEqual(completed.items.map((i) => i.questionId));
    expect(after.items.map((i) => i.question.question)).toEqual(
      completed.items.map((i) => i.question.question),
    );
    expect(after.percent).toBe(completed.percent);
    expect(after.result).toBe(completed.result);
    expect(after.status).toBe("completed");

    const snapshot = await client.oralExamQuestion.findFirst({
      where: { examId: created.examId, questionId: item.questionId },
    });
    expect(snapshot).toBeTruthy();
    expect(snapshot!.questionText).toBe(originalQuestion);
    expect(snapshot!.answerText).toBe(originalAnswer);
    expect(snapshot!.rating).not.toBeNull();

    const pdf = await asUser(adminCookie, `/api/oral/exams/${created.examId}/pdf`);
    expect(pdf.status).toBe(200);
    const text = extractPdfText(Buffer.from(await pdf.arrayBuffer()));
    expect(text).toContain(originalQuestion.slice(0, 20));
  });

  it("never draws an archived question into a new exam", async () => {
    const themeName = ORAL_MAIN_THEME_NAMES[0];
    const theme = await client.oralTheme.findUnique({ where: { name: themeName } });
    expect(theme).toBeTruthy();
    const active = await client.oralQuestion.findMany({
      where: { themeId: theme!.id, active: true },
      orderBy: { excelId: "asc" },
    });
    expect(active.length).toBeGreaterThan(2);
    const keep = active.slice(0, 2);
    const archivedIds = active.slice(2).map((q) => q.id);
    await client.oralQuestion.updateMany({
      where: { id: { in: archivedIds } },
      data: { active: false },
    });

    const created = await createExamViaApi(adminCookie, "Archiv Prüfling");
    const exam = await readJson<ExamDetail>(
      await asUser(adminCookie, `/api/oral/exams/${created.examId}`),
    );
    const themeItems = exam.items.filter((i) => keep.some((k) => k.id === i.questionId));
    expect(themeItems).toHaveLength(2);
    expect(exam.items.some((i) => archivedIds.includes(i.questionId))).toBe(false);
  });
});

describe("automatic examiner name", () => {
  it("defaults the admin to Dejan Popovic and stores it on the new exam", async () => {
    const created = await createExamViaApi(adminCookie, "Admin Prüfling");
    const exam = await readJson<ExamDetail>(
      await asUser(adminCookie, `/api/oral/exams/${created.examId}`),
    );
    expect(exam.examiner).toBe(ADMIN_DEFAULT_EXAMINER_NAME);
    expect(exam.examiner).toBe("Dejan Popovic");

    const me = await readJson<{ user: { examinerName: string } }>(
      await asUser(adminCookie, "/api/auth/me"),
    );
    expect(me.user.examinerName).toBe("Dejan Popovic");
  });

  it("defaults two different examiners to their own account names", async () => {
    const a = await createExamViaApi(examinerACookie, "Prüfling A");
    const b = await createExamViaApi(examinerBCookie, "Prüfling B");
    const examA = await readJson<ExamDetail>(
      await asUser(examinerACookie, `/api/oral/exams/${a.examId}`),
    );
    const examB = await readJson<ExamDetail>(
      await asUser(examinerBCookie, `/api/oral/exams/${b.examId}`),
    );
    expect(examA.examiner).toBe("delete-examiner-a");
    expect(examB.examiner).toBe("delete-examiner-b");
    expect(examA.examiner).not.toBe(examB.examiner);

    const me = await readJson<{ user: { examinerName: string } }>(
      await asUser(examinerACookie, "/api/auth/me"),
    );
    expect(me.user.examinerName).toBe("delete-examiner-a");
  });

  it("keeps an explicitly edited name and never rewrites an existing exam", async () => {
    const created = await createExamViaApi(examinerACookie, "Eigener Name", "Eigene Prüferin");
    const exam = await readJson<ExamDetail>(
      await asUser(examinerACookie, `/api/oral/exams/${created.examId}`),
    );
    expect(exam.examiner).toBe("Eigene Prüferin");

    const adminCreated = await createExamViaApi(adminCookie, "Bleibt Admin");
    const adminExam = await readJson<ExamDetail>(
      await asUser(adminCookie, `/api/oral/exams/${adminCreated.examId}`),
    );
    expect(adminExam.examiner).toBe("Dejan Popovic");

    // Creating a newer exam must not touch the older row.
    const reread = await readJson<ExamDetail>(
      await asUser(adminCookie, `/api/oral/exams/${created.examId}`),
    );
    expect(reread.examiner).toBe("Eigene Prüferin");
  });

  it("uses a neutral fallback when an examiner account has no usable name", () => {
    expect(defaultExaminerName({ role: "examiner", username: "   " })).toBe(FALLBACK_EXAMINER_NAME);
    expect(defaultExaminerName({ role: "examiner", username: "  anna  " })).toBe("anna");
    expect(defaultExaminerName(null)).toBeNull();
  });

  it("shows the stored examiner name in the PDF", async () => {
    const created = await createExamViaApi(adminCookie, "PDF Prüfling");
    await completeExam(client, created.examId);
    const pdf = await asUser(adminCookie, `/api/oral/exams/${created.examId}/pdf`);
    expect(pdf.status).toBe(200);
    expect(extractPdfText(Buffer.from(await pdf.arrayBuffer()))).toContain("Dejan Popovic");
  });
});
