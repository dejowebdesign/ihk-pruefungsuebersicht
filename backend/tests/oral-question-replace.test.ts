// Random question replacement in a live oral exam.
//
// The replacement must stay inside the item's theme, must never reuse a
// question the exam has already seen, must leave every other item untouched and
// must keep the replaced wording for the audit trail. Completed exams are
// immutable. The PDF and the evaluation must render the replacement that was
// actually asked.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { setPrismaClient, disconnectPrisma } from "../src/db/prisma";
import { seedOralPool } from "../src/oral/seed";
import { createUser, bootstrapAdmin } from "../src/auth/service";
import { scoreExam } from "../src/oral/scoring";
import { normalizeThemeName, ORAL_TOTAL_WEIGHT_UNITS } from "../src/oral/themes";
import { formatOverallPercent } from "../src/oral/format";
import { createApp } from "../src/api/app";

const TEST_TOKEN = "replace-token-do-not-use-in-prod-0123456789abcdef";
const ADMIN_PW = "replace-admin-passwort-123";
const EXAMINER_PW = "replace-pruefer-passwort-456";

let dbPath: string;
let client: PrismaClient;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  dbPath = path.join(os.tmpdir(), `ihk-replace-test-${Date.now()}.db`);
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

type Rating = "richtig" | "teilweise richtig" | "falsch";

interface ExamItemDto {
  id: string;
  examId: string;
  questionId: string;
  orderKey: number;
  themeName: string;
  weight: number;
  rating: Rating | null;
  points: number;
  note: string | null;
  candidateAnswer: string | null;
  question: { excelId: string; question: string; answer: string | null; source: string | null };
}

interface ExamDto {
  id: string;
  status: "draft" | "in_progress" | "completed";
  percent: number;
  result: string | null;
  completedAt: string | null;
  items: ExamItemDto[];
}

interface ReplaceDto {
  ok: true;
  item: ExamItemDto;
  replaced: {
    questionId: string;
    excelId: string;
    questionText: string;
    answerText: string | null;
    rating: Rating | null;
    points: number;
    note: string | null;
    candidateAnswer: string | null;
  };
}

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function adminHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" };
}

async function api(pathname: string, init: RequestInit = {}): Promise<Response> {
  return app.request(pathname, {
    ...init,
    headers: { ...adminHeaders(), ...((init.headers as Record<string, string>) ?? {}) },
  });
}

async function createExam(name: string): Promise<string> {
  const res = await api("/api/oral/exams", {
    method: "POST",
    body: JSON.stringify({ candidateName: name, examiner: "Testprüfer" }),
  });
  expect(res.status).toBe(201);
  return (await readJson<{ examId: string }>(res)).examId;
}

async function getExam(examId: string): Promise<ExamDto> {
  const res = await api(`/api/oral/exams/${examId}`);
  expect(res.status).toBe(200);
  return readJson<ExamDto>(res);
}

async function replace(examId: string, order: number): Promise<Response> {
  return api(`/api/oral/exams/${examId}/questions/${order}/replace`, { method: "POST" });
}

async function rate(
  examId: string,
  order: number,
  input: { rating?: Rating | null; note?: string | null; candidateAnswer?: string | null },
): Promise<void> {
  const res = await api(`/api/oral/exams/${examId}/questions/${order}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  expect(res.status).toBe(200);
}

async function complete(examId: string): Promise<void> {
  const res = await api(`/api/oral/exams/${examId}/complete`, { method: "POST" });
  expect(res.status).toBe(200);
}

/** Minimal literal-string extraction; the assertions use ASCII markers only. */
function extractPdfText(pdf: Buffer): string {
  const latin = pdf.toString("latin1");
  const out: string[] = [];
  const re = /\((?:\\.|[^\\()])*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(latin)) !== null) {
    out.push(m[0].slice(1, -1).replace(/\\([()\\])/g, "$1"));
  }
  return out.join("\n");
}

describe("POST /api/oral/exams/:id/questions/:order/replace", () => {
  it("swaps in a random question from the same theme and keeps the slot", async () => {
    const examId = await createExam("Austausch Erfolgreich");
    const before = await getExam(examId);
    const item = before.items.find((i) => i.orderKey === 1)!;

    const res = await replace(examId, 1);
    expect(res.status).toBe(200);
    const body = await readJson<ReplaceDto>(res);

    expect(body.ok).toBe(true);
    expect(body.replaced.questionId).toBe(item.questionId);
    expect(body.replaced.excelId).toBe(item.question.excelId);
    expect(body.replaced.questionText).toBe(item.question.question);
    expect(body.replaced.answerText).toBe(item.question.answer);
    expect(body.item.questionId).not.toBe(item.questionId);
    expect(body.item.question.excelId).not.toBe(item.question.excelId);

    const after = await getExam(examId);
    const swapped = after.items.find((i) => i.orderKey === 1)!;
    expect(swapped.id).toBe(item.id);
    expect(swapped.orderKey).toBe(1);
    expect(swapped.themeName).toBe(item.themeName);
    expect(swapped.weight).toBe(item.weight);
    expect(swapped.questionId).toBe(body.item.questionId);
    expect(swapped.question.excelId).toBe(body.item.question.excelId);
    expect(swapped.question.question).toBe(body.item.question.question);
    expect(swapped.question.answer).toBe(body.item.question.answer);

    // The replacement's pool row really belongs to the same theme.
    const [oldPool, newPool] = await Promise.all([
      client.oralQuestion.findUnique({
        where: { id: item.questionId },
        include: { theme: { select: { name: true } } },
      }),
      client.oralQuestion.findUnique({
        where: { id: swapped.questionId },
        include: { theme: { select: { name: true } } },
      }),
    ]);
    expect(normalizeThemeName(newPool!.theme.name)).toBe(
      normalizeThemeName(oldPool!.theme.name),
    );
    expect(normalizeThemeName(swapped.themeName)).toBe(
      normalizeThemeName(newPool!.theme.name),
    );

    // Every other slot is byte-for-byte unchanged.
    for (const other of before.items.filter((i) => i.orderKey !== 1)) {
      const still = after.items.find((i) => i.orderKey === other.orderKey)!;
      expect(still.id).toBe(other.id);
      expect(still.questionId).toBe(other.questionId);
      expect(still.rating).toBe(other.rating);
      expect(still.note).toBe(other.note);
      expect(still.candidateAnswer).toBe(other.candidateAnswer);
      expect(still.question.question).toBe(other.question.question);
      expect(still.question.answer).toBe(other.question.answer);
    }
    expect(new Set(after.items.map((i) => i.questionId)).size).toBe(after.items.length);
  });

  it("never draws a question the exam has already seen", async () => {
    const examId = await createExam("Austausch Ausschluss");
    const before = await getExam(examId);
    const seen = new Set(before.items.map((i) => i.questionId));

    for (let round = 0; round < 5; round++) {
      const res = await replace(examId, 1);
      expect(res.status).toBe(200);
      const body = await readJson<ReplaceDto>(res);
      expect(seen.has(body.item.questionId)).toBe(false);
      seen.add(body.item.questionId);

      const after = await getExam(examId);
      expect(new Set(after.items.map((i) => i.questionId)).size).toBe(after.items.length);
    }

    // The history keeps every replaced question; none of them may return.
    const items = await client.oralExamQuestion.findMany({
      where: { examId },
      select: { id: true },
    });
    const history = await client.oralExamQuestionReplacement.findMany({
      where: { examItemId: { in: items.map((i) => i.id) } },
      select: { questionId: true },
    });
    expect(history.length).toBe(5);
    for (const h of history) expect(seen.has(h.questionId)).toBe(true);
  });

  it("resets only the replaced item's rating/answer and preserves the others", async () => {
    const examId = await createExam("Austausch Bewertungen");
    await rate(examId, 1, {
      rating: "richtig",
      note: "Alte Notiz",
      candidateAnswer: "Alte Antwort",
    });
    await rate(examId, 2, {
      rating: "teilweise richtig",
      note: "Bleibt",
      candidateAnswer: "Bleibt auch",
    });
    const before = await getExam(examId);

    expect((await replace(examId, 1)).status).toBe(200);
    const after = await getExam(examId);
    const swapped = after.items.find((i) => i.orderKey === 1)!;
    const untouched = after.items.find((i) => i.orderKey === 2)!;
    const untouchedBefore = before.items.find((i) => i.orderKey === 2)!;

    expect(swapped.rating).toBeNull();
    expect(swapped.note).toBeNull();
    expect(swapped.candidateAnswer).toBeNull();
    expect(untouched.rating).toBe("teilweise richtig");
    expect(untouched.note).toBe("Bleibt");
    expect(untouched.candidateAnswer).toBe("Bleibt auch");
    expect(untouched.questionId).toBe(untouchedBefore.questionId);

    const scored = scoreExam(
      after.items.map((i) => ({
        themeName: normalizeThemeName(i.themeName),
        weight: i.weight,
        rating: i.rating,
      })),
      { totalUnits: ORAL_TOTAL_WEIGHT_UNITS },
    );
    expect(after.percent).toBe(scored.percent);
    expect(after.percent).toBeLessThan(before.percent);
  });

  it("keeps the replaced question and its rating state in the audit history", async () => {
    const examId = await createExam("Austausch Historie");
    await rate(examId, 1, {
      rating: "teilweise richtig",
      note: "Notiz zur Originalfrage",
      candidateAnswer: "Antwort zur Originalfrage",
    });
    const before = await getExam(examId);
    const item = before.items.find((i) => i.orderKey === 1)!;

    expect((await replace(examId, 1)).status).toBe(200);

    const rows = await client.oralExamQuestionReplacement.findMany({
      where: { examItemId: item.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].questionId).toBe(item.questionId);
    expect(rows[0].excelId).toBe(item.question.excelId);
    expect(rows[0].questionText).toBe(item.question.question);
    expect(rows[0].answerText).toBe(item.question.answer);
    expect(rows[0].rating).toBe("teilweise richtig");
    expect(rows[0].note).toBe("Notiz zur Originalfrage");
    expect(rows[0].candidateAnswer).toBe("Antwort zur Originalfrage");
  });

  it("refuses to change a completed exam", async () => {
    const examId = await createExam("Austausch Abgeschlossen");
    await rate(examId, 1, { rating: "richtig" });
    await complete(examId);
    const before = await getExam(examId);
    const item = before.items.find((i) => i.orderKey === 1)!;

    const res = await replace(examId, 1);
    expect(res.status).toBe(409);

    const after = await getExam(examId);
    const still = after.items.find((i) => i.orderKey === 1)!;
    expect(still.questionId).toBe(item.questionId);
    expect(still.question.question).toBe(item.question.question);
    expect(still.rating).toBe("richtig");
    expect(after.status).toBe("completed");
    expect(after.percent).toBe(before.percent);
    expect(after.result).toBe(before.result);
    expect(after.completedAt).toBe(before.completedAt);
    expect(
      await client.oralExamQuestionReplacement.count({
        where: { examItemId: item.id },
      }),
    ).toBe(0);
  });

  it("does not touch any other exam", async () => {
    const historicalId = await createExam("Austausch Historisch");
    await rate(historicalId, 1, { rating: "richtig", note: "Alt" });
    await complete(historicalId);
    const before = await client.oralExam.findUnique({
      where: { id: historicalId },
      include: {
        items: { orderBy: { orderKey: "asc" } },
      },
    });

    const liveId = await createExam("Austausch Live");
    expect((await replace(liveId, 1)).status).toBe(200);

    const after = await client.oralExam.findUnique({
      where: { id: historicalId },
      include: {
        items: { orderBy: { orderKey: "asc" } },
      },
    });
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
  });

  it("returns 404 for an unknown exam and 400 for an invalid slot", async () => {
    expect(
      (await replace("does-not-exist", 1)).status,
    ).toBe(404);

    const examId = await createExam("Austausch Ungültig");
    expect((await replace(examId, 0)).status).toBe(400);
    expect((await replace(examId, 16)).status).toBe(400);
    expect((await replace(examId, Number.NaN)).status).toBe(400);

    // An item that is not part of the exam is a 404, not a silent no-op.
    const items = await client.oralExamQuestion.findMany({ where: { examId } });
    await client.oralExamQuestion.delete({ where: { id: items[0].id } });
    expect((await replace(examId, items[0].orderKey)).status).toBe(404);
  });

  it("keeps the question when the theme has no unused replacement", async () => {
    const suffix = Date.now();
    const theme = await client.oralTheme.create({
      data: { orderKey: 9001, name: `Test-Einzelthema ${suffix}`, weight: 0 },
    });
    const question = await client.oralQuestion.create({
      data: {
        excelId: `TEST-${suffix}`,
        themeId: theme.id,
        nr: 1,
        question: "Einzige Frage im Themenbereich?",
        answer: "Einzige Musterantwort.",
      },
    });
    const candidate = await client.oralCandidate.create({
      data: { name: `Einzelthema Prüfling ${suffix}` },
    });
    const exam = await client.oralExam.create({
      data: {
        candidateId: candidate.id,
        status: "in_progress",
        scoringVersion: 2,
        maxPoints: 100,
      },
    });
    const item = await client.oralExamQuestion.create({
      data: {
        examId: exam.id,
        questionId: question.id,
        orderKey: 1,
        themeName: theme.name,
        weight: 0,
        questionText: question.question,
        answerText: question.answer,
      },
    });

    try {
      const res = await replace(exam.id, 1);
      expect(res.status).toBe(409);
      expect((await readJson<{ error: string }>(res)).error).toBe(
        "no replacement question available in this theme",
      );

      const still = await client.oralExamQuestion.findUnique({ where: { id: item.id } });
      expect(still!.questionId).toBe(question.id);
      expect(still!.questionText).toBe(question.question);
      expect(
        await client.oralExamQuestionReplacement.count({ where: { examItemId: item.id } }),
      ).toBe(0);
    } finally {
      await client.oralExam.delete({ where: { id: exam.id } });
      await client.oralCandidate.delete({ where: { id: candidate.id } });
      await client.oralQuestion.delete({ where: { id: question.id } });
      await client.oralTheme.delete({ where: { id: theme.id } });
    }
  });

  it("allows staff, rejects anonymous callers, and never duplicates under parallel calls", async () => {
    const username = `replacepruefer${Date.now()}`;
    await createUser(client, { username, password: EXAMINER_PW, role: "examiner" });
    const login = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password: EXAMINER_PW }),
    });
    expect(login.status).toBe(200);
    const cookie = (login.headers.get("set-cookie") ?? "").match(/ihk_session=([^;]+)/)![1];

    const examId = await createExam("Austausch Rollen");
    const anonymous = await app.request(
      `/api/oral/exams/${examId}/questions/1/replace`,
      { method: "POST" },
    );
    expect(anonymous.status).toBe(401);

    const asExaminer = await app.request(
      `/api/oral/exams/${examId}/questions/1/replace`,
      { method: "POST", headers: { cookie: `ihk_session=${cookie}` } },
    );
    expect(asExaminer.status).toBe(200);

    const [a, b] = await Promise.all([replace(examId, 2), replace(examId, 3)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);

    const after = await getExam(examId);
    expect(after.items).toHaveLength(15);
    expect(new Set(after.items.map((i) => i.questionId)).size).toBe(15);
  });

  it("renders the replacement in the evaluation and the PDF", async () => {
    const examId = await createExam("Austausch PDF");
    await rate(examId, 1, { rating: "richtig", note: "Alte Bewertung" });
    const before = await getExam(examId);
    const oldItem = before.items.find((i) => i.orderKey === 1)!;

    const res = await replace(examId, 1);
    expect(res.status).toBe(200);
    const body = await readJson<ReplaceDto>(res);
    const newItem = body.item;
    expect(newItem.question.excelId).not.toBe(oldItem.question.excelId);

    // Grade the question that is now actually being asked.
    await rate(examId, 1, { rating: "falsch", note: "Neue Bewertung" });
    await complete(examId);

    const completed = await getExam(examId);
    const scored = scoreExam(
      completed.items.map((i) => ({
        themeName: normalizeThemeName(i.themeName),
        weight: i.weight,
        rating: i.rating,
      })),
    );
    expect(completed.percent).toBe(scored.percent);

    const pdfRes = await api(`/api/oral/exams/${examId}/pdf`);
    expect(pdfRes.status).toBe(200);
    const pdf = Buffer.from(await pdfRes.arrayBuffer());
    const text = extractPdfText(pdf);

    expect(text).toContain(`Frage-ID: ${newItem.question.excelId}`);
    expect(text).not.toContain(`Frage-ID: ${oldItem.question.excelId}`);
    expect(text).toContain(`${formatOverallPercent(completed.percent)} %`);
    expect(text).toContain("Falsch");
  });
});
