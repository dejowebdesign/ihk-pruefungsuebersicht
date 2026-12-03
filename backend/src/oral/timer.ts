// Absolute timing for the 15-minute oral-exam countdown.
//
// The timer is derived from persisted server timestamps, never from a client
// counter, so reloading or reopening an exam cannot restart it. Historical
// in-progress rows without timing get a stable fallback from createdAt: they
// keep counting from the moment the row was created instead of jumping back to
// 15:00 on every request.

export const ORAL_EXAM_DURATION_MS = 15 * 60 * 1000;

export interface ExamTimingFields {
  status: string;
  startedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface ExamTiming {
  startedAt: Date | null;
  expiresAt: Date | null;
}

/** Timestamp pair for a clock that starts now. */
export function startExamTiming(now: Date = new Date()): ExamTiming {
  return {
    startedAt: now,
    expiresAt: new Date(now.getTime() + ORAL_EXAM_DURATION_MS),
  };
}

/**
 * Stored timing when complete, otherwise a derived one.
 *
 * - in_progress + both fields: use them unchanged;
 * - in_progress + only one field: derive the missing side from the 15-minute
 *   duration (defensive, for partially written legacy rows);
 * - in_progress + neither field: use createdAt, which is the only stable
 *   server-side approximation of when the legacy exam started;
 * - draft/completed: no running timer (completed keeps its stored fields).
 */
export function effectiveExamTiming(exam: ExamTimingFields): ExamTiming {
  if (exam.status !== "in_progress") {
    return { startedAt: exam.startedAt, expiresAt: exam.expiresAt };
  }
  if (exam.startedAt && exam.expiresAt) {
    return { startedAt: exam.startedAt, expiresAt: exam.expiresAt };
  }
  if (exam.startedAt) {
    return {
      startedAt: exam.startedAt,
      expiresAt: new Date(exam.startedAt.getTime() + ORAL_EXAM_DURATION_MS),
    };
  }
  if (exam.expiresAt) {
    return {
      startedAt: new Date(exam.expiresAt.getTime() - ORAL_EXAM_DURATION_MS),
      expiresAt: exam.expiresAt,
    };
  }
  return {
    startedAt: exam.createdAt,
    expiresAt: new Date(exam.createdAt.getTime() + ORAL_EXAM_DURATION_MS),
  };
}

/** Attach the effective timing to an API exam object without mutating it. */
export function withExamTiming<T extends ExamTimingFields>(exam: T): T & ExamTiming {
  return { ...exam, ...effectiveExamTiming(exam) };
}
