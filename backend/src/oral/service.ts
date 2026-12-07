// Oral exam service: create / rate / complete / read exams.
//
// Phase 19 changes:
//   - new exams are created with scoringVersion 3 (weighted percentage with
//     integer theme units: 2 units for BGB/StGB/Umgang mit Menschen, 1 for the
//     other six themes; 12 units = 100 %),
//   - the question set is the fixed 15-question distribution (9 themes), with
//     no rotating extra question,
//   - the cached score is recomputed with the scorer matching the exam's
//     scoringVersion, so Phase 11 and pre-Phase-11 exams keep their historical
//     result.
//
// All write operations run in a transaction and the concrete question set is
// created immutably (never regenerated).

import { Prisma, PrismaClient } from "@prisma/client";
import { drawExam, groupByTheme, type Rng } from "./randomize";
import {
  scoreExam,
  scoreExamLegacy,
  isRating,
  ORAL_MAX_POINTS,
  type Rating,
} from "./scoring";
import { ORAL_TOTAL_WEIGHT_UNITS, normalizeThemeName } from "./themes";
import { isSeedQuestion } from "./seed";
import { startExamTiming } from "./timer";

/**
 * Current grading model. Exams created now use the weighted percentage model
 * with integer theme units (12 units = 100 %).
 */
export const SCORING_VERSION_PERCENT_15 = 3;
/** Phase 11 percentage model (stored weights are already percentages). */
export const SCORING_VERSION_PERCENT = 2;
/** Legacy points model, retained for pre-Phase-11 exams. */
export const SCORING_VERSION_POINTS = 1;

export type ExamStatus = "draft" | "in_progress" | "completed";

export const EXAM_STATUSES: readonly ExamStatus[] = [
  "draft",
  "in_progress",
  "completed",
] as const;

export interface CreateExamInput {
  candidateName: string;
  examDate?: string | null; // ISO date
  examiner?: string | null;
  status?: ExamStatus;
  /** Creating account (audit only — every staff member may run every exam). */
  userId?: string | null;
}

export interface RateInput {
  rating?: Rating | null;
  /** Examiner note (Prüferkommentar). */
  note?: string | null;
  /** The candidate's own answer as documented during the exam. */
  candidateAnswer?: string | null;
}

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

/**
 * Recompute and persist the cached score for an exam from its items, using the
 * scorer that matches the exam's scoringVersion.
 *
 * `normalizeThemeName` maps the retired pre-Phase-11 Gewerberecht label onto
 * the current Gewerberecht theme. The Phase 11 merged name is deliberately NOT
 * aliased, so historical exams keep their own theme snapshot.
 */
async function recomputeScoreTx(tx: Tx, examId: string): Promise<void> {
  const exam = await tx.oralExam.findUnique({
    where: { id: examId },
    select: { scoringVersion: true },
  });
  if (!exam) throw new Error("exam not found");

  const items = await tx.oralExamQuestion.findMany({
    where: { examId },
    select: { weight: true, rating: true, themeName: true },
  });

  if (exam.scoringVersion === SCORING_VERSION_POINTS) {
    // Legacy: per-question points, percent = points/100. Untouched math.
    const scored = scoreExamLegacy(
      items.map((i) => ({ weight: i.weight, rating: (i.rating as Rating | null) ?? null })),
      ORAL_MAX_POINTS,
    );
    await tx.oralExam.update({
      where: { id: examId },
      data: {
        maxPoints: scored.maxPoints,
        totalPoints: scored.totalPoints,
        percent: scored.percent,
        result: scored.result,
      },
    });
    return;
  }

  // Current: weighted percentage. Version 3 stores integer theme units;
  // version 2 stores the weight already as a percentage.
  const totalUnits =
    exam.scoringVersion >= SCORING_VERSION_PERCENT_15 ? ORAL_TOTAL_WEIGHT_UNITS : 100;
  const scored = scoreExam(
    items.map((i) => ({
      themeName: normalizeThemeName(i.themeName),
      weight: i.weight,
      rating: (i.rating as Rating | null) ?? null,
    })),
    { totalUnits },
  );
  await tx.oralExam.update({
    where: { id: examId },
    data: {
      maxPoints: ORAL_MAX_POINTS, // legacy column, not displayed any more
      totalPoints: 0, // legacy column, not displayed any more
      percent: scored.percent,
      result: scored.result,
    },
  });
}

async function recomputeScore(db: PrismaClient, examId: string): Promise<void> {
  await db.$transaction((tx) => recomputeScoreTx(tx, examId));
}

/**
 * Create a new exam with a freshly drawn, persisted question set.
 * The candidate is created by name (so the same name reuses a candidate row).
 */
export async function createExam(
  db: PrismaClient,
  input: CreateExamInput,
  rng: Rng = Math.random,
): Promise<{ examId: string }> {
  const name = input.candidateName.trim();
  if (!name) throw new Error("candidateName is required");

  // Build the per-theme pool map from the stored themes/questions.
  const themes = await db.oralTheme.findMany();
  const themeNameById = new Map(themes.map((t) => [t.id, normalizeThemeName(t.name)]));
  // `question`/`answer` are read here so the exam can freeze the wording the
  // candidate was actually asked. The pool row may be rewritten later by a
  // re-import; the exam must not follow that change.
  const allQ = await db.oralQuestion.findMany({
    where: { active: true },
    select: { id: true, excelId: true, themeId: true, question: true, answer: true },
  });
  const snapshotById = new Map(
    allQ.map((q) => [q.id, { questionText: q.question, answerText: q.answer }]),
  );
  const pool = allQ.map((q) => ({
    id: q.id,
    excelId: q.excelId,
    themeName: themeNameById.get(q.themeId) ?? "",
  }));
  if (pool.length === 0) throw new Error("oral question pool is empty — run seed first");
  const perTheme = groupByTheme(pool);
  const status = input.status ?? "draft";
  // Creating an in-progress exam is the actual start. A draft has no running
  // clock; it starts when it later transitions to in_progress.
  const timing = status === "in_progress" ? startExamTiming() : null;

  // Persist candidate + exam + questions atomically.
  //
  // SQLite allows only one writer at a time, so concurrent exam starts queue on
  // the write lock. Prisma's default interactive-transaction budget (2s wait /
  // 5s runtime) is too tight for that queue and surfaces as a spurious
  // "Operations timed out" instead of simply waiting its turn. The generous
  // budget below lets parallel starts serialise cleanly; each transaction is
  // short, so the queue drains in milliseconds.
  const examId = await db.$transaction(
    async (tx) => {
      const slots = drawExam(rng, perTheme);

      const candidate = await tx.oralCandidate.upsert({
        where: { name },
        create: { name },
        update: {},
      });

      const exam = await tx.oralExam.create({
        data: {
          candidateId: candidate.id,
          userId: input.userId ?? null,
          examDate: input.examDate ? new Date(input.examDate) : null,
          examiner: input.examiner ?? null,
          status,
          startedAt: timing?.startedAt ?? null,
          expiresAt: timing?.expiresAt ?? null,
          scoringVersion: SCORING_VERSION_PERCENT_15,
          maxPoints: ORAL_MAX_POINTS,
        },
      });

      // Snapshot theme name, theme weight AND the full question wording at
      // creation, so the exam stays stable even if the pool/themes change later.
      await tx.oralExamQuestion.createMany({
        data: slots.map((s) => {
          const snap = snapshotById.get(s.questionId);
          return {
            examId: exam.id,
            questionId: s.questionId,
            orderKey: s.orderKey,
            themeName: s.themeName,
            weight: s.weight,
            questionText: snap?.questionText ?? null,
            answerText: snap?.answerText ?? null,
            rating: null,
            points: 0, // legacy column; percent scoring does not use it
            note: null,
            candidateAnswer: null,
          };
        }),
      });

      await recomputeScoreTx(tx, exam.id);
      return exam.id;
    },
    { maxWait: 30_000, timeout: 30_000 },
  );

  return { examId };
}

/** Rate a single exam question (and recompute the exam score). */
export async function rateQuestion(
  db: PrismaClient,
  examId: string,
  orderKey: number,
  input: RateInput,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const item = await tx.oralExamQuestion.findFirst({
      where: { examId, orderKey },
    });
    if (!item) throw new Error("exam question not found");

    const rating = input.rating === undefined ? item.rating : input.rating;
    if (rating !== null && rating !== undefined && !isRating(rating)) {
      throw new Error(`invalid rating: ${rating}`);
    }

    // `points` is a legacy column only; the percentage model derives everything
    // from the rating, so it is kept at 0 and never read by the scorer.
    await tx.oralExamQuestion.update({
      where: { id: item.id },
      data: {
        rating: rating ?? null,
        points: 0,
        note: input.note === undefined ? item.note : input.note,
        candidateAnswer:
          input.candidateAnswer === undefined ? item.candidateAnswer : input.candidateAnswer,
      },
    });

    // Keep exam status moving: any rating ⇒ in_progress (unless completed).
    // The first transition also starts the absolute 15-minute clock.
    const exam = await tx.oralExam.findUnique({ where: { id: examId } });
    if (exam && exam.status === "draft") {
      await tx.oralExam.update({
        where: { id: examId },
        data: {
          status: "in_progress",
          ...(exam.startedAt ? {} : startExamTiming()),
        },
      });
    }
  });
  await recomputeScore(db, examId);
}

/** Mark an exam completed (finalizes the score snapshot). */
export async function completeExam(db: PrismaClient, examId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    await recomputeScoreTx(tx, examId);
    await tx.oralExam.update({
      where: { id: examId },
      data: { status: "completed", completedAt: new Date() },
    });
  });
}

// ---- random question replacement (live exam only) ----

export class ExamQuestionNotFoundError extends Error {
  constructor(examId: string, orderKey: number) {
    super(`exam question not found: ${examId}#${orderKey}`);
    this.name = "ExamQuestionNotFoundError";
  }
}

export class ExamCompletedError extends Error {
  constructor(examId: string) {
    super(`exam is completed: ${examId}`);
    this.name = "ExamCompletedError";
  }
}

export class NoReplacementAvailableError extends Error {
  constructor(themeName: string) {
    super(`no replacement question available in theme "${themeName}"`);
    this.name = "NoReplacementAvailableError";
  }
}

export interface ReplacedQuestionSnapshot {
  questionId: string;
  excelId: string;
  questionText: string;
  answerText: string | null;
  rating: string | null;
  points: number;
  note: string | null;
  candidateAnswer: string | null;
}

export interface ReplaceQuestionResult {
  item: {
    id: string;
    examId: string;
    questionId: string;
    orderKey: number;
    themeName: string;
    weight: number;
    rating: string | null;
    points: number;
    note: string | null;
    candidateAnswer: string | null;
    questionText: string | null;
    answerText: string | null;
    question: {
      excelId: string;
      question: string;
      answer: string | null;
      source: string | null;
    };
  };
  replaced: ReplacedQuestionSnapshot;
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

/**
 * Replace the question at `orderKey` with a random unused question from the
 * same theme.
 *
 * Guarantees:
 *   - the slot, theme snapshot and weight stay untouched (15-question shape),
 *   - the replacement is from the item's (normalized) theme and was never used
 *     in this exam before — neither currently nor in a previous replacement,
 *   - only the target item changes; every other item and rating is untouched,
 *   - the replaced question's wording and rating state is copied to the audit
 *     table before the live item is overwritten,
 *   - completed exams are refused,
 *   - concurrent requests cannot produce duplicate questions: the
 *     (examId, questionId) unique index rejects a race and the transaction is
 *     retried with a fresh read.
 */
export async function replaceExamQuestion(
  db: PrismaClient,
  examId: string,
  orderKey: number,
  rng: Rng = Math.random,
): Promise<ReplaceQuestionResult> {
  const MAX_ATTEMPTS = 3;
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      return await db.$transaction(
        async (tx) => {
          const exam = await tx.oralExam.findUnique({
            where: { id: examId },
            select: { id: true, status: true },
          });
          if (!exam) throw new ExamNotFoundError(examId);
          if (exam.status === "completed") throw new ExamCompletedError(examId);

          const items = await tx.oralExamQuestion.findMany({
            where: { examId },
            include: {
              question: { select: { excelId: true, question: true, answer: true } },
            },
          });
          const item = items.find((i) => i.orderKey === orderKey);
          if (!item) throw new ExamQuestionNotFoundError(examId, orderKey);

          // Never reuse a question this exam has already seen, including one
          // that was replaced away earlier (kept in the audit table).
          const history = await tx.oralExamQuestionReplacement.findMany({
            where: { examItemId: { in: items.map((i) => i.id) } },
            select: { questionId: true },
          });
          const usedIds = new Set([
            ...items.map((i) => i.questionId),
            ...history.map((h) => h.questionId),
          ]);

          const themeName = normalizeThemeName(item.themeName);
          const themes = await tx.oralTheme.findMany({ select: { id: true, name: true } });
          const theme = themes.find((t) => normalizeThemeName(t.name) === themeName);
          if (!theme) throw new NoReplacementAvailableError(item.themeName);

          const candidates = await tx.oralQuestion.findMany({
            where: { themeId: theme.id, active: true, id: { notIn: [...usedIds] } },
            select: { id: true, excelId: true, question: true, answer: true },
          });
          if (candidates.length === 0) throw new NoReplacementAvailableError(item.themeName);

          const pick = Math.min(
            candidates.length - 1,
            Math.max(0, Math.floor(rng() * candidates.length)),
          );
          const next = candidates[pick];

          const replaced: ReplacedQuestionSnapshot = {
            questionId: item.questionId,
            excelId: item.question.excelId,
            questionText: item.questionText ?? item.question.question,
            answerText: item.answerText ?? item.question.answer,
            rating: item.rating,
            points: item.points,
            note: item.note,
            candidateAnswer: item.candidateAnswer,
          };

          await tx.oralExamQuestionReplacement.create({
            data: { examItemId: item.id, ...replaced },
          });

          const updated = await tx.oralExamQuestion.update({
            where: { id: item.id },
            data: {
              questionId: next.id,
              questionText: next.question,
              answerText: next.answer,
              // The replacement is a fresh question: a rating/answer written
              // for the old wording must not carry over (it is kept above).
              rating: null,
              points: 0,
              note: null,
              candidateAnswer: null,
            },
            include: {
              question: {
                select: { excelId: true, question: true, answer: true, source: true },
              },
            },
          });

          await recomputeScoreTx(tx, examId);

          return { item: updated, replaced };
        },
        { maxWait: 30_000, timeout: 30_000 },
      );
    } catch (error) {
      if (isUniqueConstraintError(error) && attempt < MAX_ATTEMPTS - 1) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }

  throw lastError ?? new Error("could not replace exam question");
}

/** Update exam metadata (date/examiner/status) without touching questions. */
export async function updateExam(
  db: PrismaClient,
  examId: string,
  input: { examDate?: string | null; examiner?: string | null; status?: ExamStatus },
): Promise<void> {
  const current = await db.oralExam.findUnique({
    where: { id: examId },
    select: { status: true, startedAt: true },
  });
  if (!current) throw new Error("exam not found");

  const data: Record<string, unknown> = {};
  if (input.examDate !== undefined) data.examDate = input.examDate ? new Date(input.examDate) : null;
  if (input.examiner !== undefined) data.examiner = input.examiner ?? null;
  if (input.status !== undefined) {
    data.status = input.status;
    if (input.status === "completed") data.completedAt = new Date();
    // Start the clock only on the first transition into in_progress. Repeated
    // PATCHes (or a metadata edit) must never reset a running timer.
    if (input.status === "in_progress" && current.status !== "in_progress" && !current.startedAt) {
      Object.assign(data, startExamTiming());
    }
  }
  await db.oralExam.update({ where: { id: examId }, data });
  if (input.status) await recomputeScore(db, examId);
}

export interface DeletePoolQuestionResult {
  id: string;
  /** True when the row was kept for history and only deactivated. */
  archived: boolean;
  /** True when the row was physically removed (never for a linked/seed row). */
  deleted: boolean;
}

/** Thrown by deletePoolQuestion for an unknown question id (mapped to HTTP 404). */
export class QuestionNotFoundError extends Error {
  constructor(questionId: string) {
    super(`question not found: ${questionId}`);
    this.name = "QuestionNotFoundError";
  }
}

/**
 * Remove a pool question from future exams without endangering history.
 *
 * A question is ARCHIVED when it is linked to a live exam slot, referenced by
 * the replacement audit trail, or comes from the shipped seed file:
 *   - the FK from OralExamQuestion and the historical snapshots stay valid;
 *   - the seeder still finds the row, so it cannot recreate the question on the
 *     next restart (and it never flips `active` back to true).
 * A manually created question with no links is physically deleted. The check
 * and the write run in one transaction; if a concurrent exam links the row
 * between the check and the DELETE, the FK error is caught and the row is
 * archived instead.
 */
export async function deletePoolQuestion(
  db: PrismaClient,
  questionId: string,
): Promise<DeletePoolQuestionResult> {
  try {
    return await db.$transaction(
      async (tx) => {
        const question = await tx.oralQuestion.findUnique({
          where: { id: questionId },
          select: { id: true, excelId: true, active: true },
        });
        if (!question) throw new QuestionNotFoundError(questionId);

        const [examLinks, replacementLinks] = await Promise.all([
          tx.oralExamQuestion.count({ where: { questionId } }),
          tx.oralExamQuestionReplacement.count({ where: { questionId } }),
        ]);
        if (examLinks > 0 || replacementLinks > 0 || isSeedQuestion(question.excelId)) {
          if (question.active) {
            await tx.oralQuestion.update({
              where: { id: questionId },
              data: { active: false },
            });
          }
          return { id: questionId, archived: true, deleted: false };
        }

        await tx.oralQuestion.delete({ where: { id: questionId } });
        return { id: questionId, archived: false, deleted: true };
      },
      { maxWait: 30_000, timeout: 30_000 },
    );
  } catch (e) {
    // P2003: a concurrent exam linked the question after our check. Archive it
    // rather than losing the reference; the transaction itself rolled back.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") {
      await db.oralQuestion.update({ where: { id: questionId }, data: { active: false } });
      return { id: questionId, archived: true, deleted: false };
    }
    throw e;
  }
}

export interface DeleteExamResult {
  deletedExamId: string;
  deletedItems: number;
  /** Candidate rows removed because no other exam referenced them any more. */
  deletedCandidates: string[];
}

/**
 * Delete one exam and its dependent exam entries, atomically.
 *
 * Guarantees:
 *   - runs in a single transaction, so an exam is never left half-deleted;
 *   - removes ONLY OralExamQuestion rows belonging to this exam (the question
 *     pool in OralQuestion/OralTheme is never touched, and historical exams of
 *     other candidates keep their exact question set and ratings);
 *   - a candidate is deleted only when it has no remaining exams — candidates
 *     shared with other exams are kept;
 *   - throws ExamNotFoundError on an unknown id (mapped to HTTP 404 by the
 *     route) without having performed any write.
 */
export async function deleteExam(db: PrismaClient, examId: string): Promise<DeleteExamResult> {
  return db.$transaction(async (tx) => {
    const exam = await tx.oralExam.findUnique({
      where: { id: examId },
      select: { id: true, candidateId: true },
    });
    if (!exam) throw new ExamNotFoundError(examId);

    const items = await tx.oralExamQuestion.deleteMany({ where: { examId } });
    await tx.oralExam.delete({ where: { id: examId } });

    const deletedCandidates: string[] = [];
    const remaining = await tx.oralExam.count({ where: { candidateId: exam.candidateId } });
    if (remaining === 0) {
      await tx.oralCandidate.delete({ where: { id: exam.candidateId } });
      deletedCandidates.push(exam.candidateId);
    }

    return { deletedExamId: examId, deletedItems: items.count, deletedCandidates };
  });
}

/** Thrown by deleteExam for an unknown exam id (mapped to HTTP 404). */
export class ExamNotFoundError extends Error {
  constructor(examId: string) {
    super(`exam not found: ${examId}`);
    this.name = "ExamNotFoundError";
  }
}
