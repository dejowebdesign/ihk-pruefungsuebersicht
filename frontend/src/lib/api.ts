// Typed client for the Hono backend API. All data comes from here — the
// frontend never touches Google Sheets.

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface Paginated<T> {
  data: T[];
  pagination: Pagination;
}

export interface ApiError {
  error: string;
}

export interface ImportRun {
  id: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  sheetsDetected: number;
  sheetsImported: number;
  sheetFailures: number;
  ihkLocations: number;
  questions: number;
  caseExamples: number;
  changeCount: number;
  lastError: string | null;
}

export interface ImportStatus {
  lastSuccess: (ImportRun & { lastError: string | null }) | null;
  lastAttempt: ImportRun | null;
}

export interface SheetMeta {
  id: string;
  gid: string;
  originalName: string;
  sheetType: string;
  headers: unknown[];
  numRows: number;
  numCols: number;
  importRunId: string;
  _count?: { rawRows: number };
}

export interface IhkLocation {
  id: string;
  nr: number;
  ihkShortName: string;
  officialName: string;
  skp: string | null;
  bundesland: string | null;
  writtenForm: string | null;
  writtenResultImmediate: string | null;
  sameDay: string | null;
  intervalWrittenOral: string | null;
  examinerCount: string | null;
  groupFormat: string | null;
  fallbeispiel: string | null;
  koFallbeispiel: string | null;
  punktesystem: string | null;
  vorbereitung: string | null;
  notizen: string | null;
  dataState: string | null;
  lastUpdatedRaw: string | null;
  bezirk: string | null;
  adresse: string | null;
  telefon: string | null;
  website: string | null;
  ansprechpartner: string | null;
  durchwahl: string | null;
  email: string | null;
  routeUrl: string | null;
  sourceSheetId: string;
}

export interface IhkExamFocusTopic {
  id: string;
  name: string;
  riskLevel: number | null;
  riskLabel: string | null;
  riskRaw: string | null;
  reason: string | null;
  sortOrder: number;
  sourceRowNumber: number | null;
}

export interface IhkExamFocusWeight {
  id: string;
  area: string;
  /** Original table header: "Gewichtung" or "Wahrscheinlichkeit". */
  metric: string;
  weightRaw: string | null;
  weightLevel: number | null;
  trend: string | null;
  sortOrder: number;
  sourceRowNumber: number | null;
}

export interface IhkExamFocus {
  id: string;
  sourceSheetName: string | null;
  sourceRowNumber: number | null;
  mainFocusRaw: string | null;
  mainFocus: string[];
  warnings: string[];
  topics: IhkExamFocusTopic[];
  weights: IhkExamFocusWeight[];
}

export interface IhkDetail extends IhkLocation {
  sourceSheet: {
    id: string;
    originalName: string;
    gid: string;
    sheetType: string;
  };
  importRun: {
    id: string;
    startedAt: string;
    finishedAt: string | null;
  };
  semantics: Array<{ field: string; value: string | null }>;
  /** Absent in pre-migration responses/fixtures; null when no focus data exists. */
  examFocus?: IhkExamFocus | null;
}

export interface Question {
  id: string;
  masterId: string | null;
  category: string | null;
  question: string;
  answer: string | null;
  legalBasis: string | null;
  difficulty: string | null;
  cluster: string | null;
  followUp1: string | null;
  followUp2: string | null;
}

export interface CaseExample {
  id: string;
  masterId: string | null;
  category: string | null;
  scenario: string;
  perfectAnswer: string | null;
  legalBasis: string | null;
  difficulty: string | null;
  cluster: string | null;
  followUp1: string | null;
  answer1: string | null;
  followUp2: string | null;
  answer2: string | null;
}

export interface SchedulerStatus {
  running: boolean;
  intervalHours: number;
  lastSuccess: ImportRun | null;
  lastAttempt: ImportRun | null;
}

// ── Oral exam (Phase 8) ────────────────────────────────────────────────────

export interface OralTheme {
  id: string;
  orderKey: number;
  name: string;
  /**
   * Weight in integer units for Phase 19 exams (core themes 2, others 1,
   * sum 12). It is not a percentage; use `weightPercent`/the breakdown for
   * display.
   */
  weight: number;
}

export interface OralQuestion {
  id: string;
  excelId: string;
  themeId: string;
  nr: number | null;
  source: string | null;
  question: string;
  answer: string | null;
  checked: string | null;
  /** Archived questions stay for history but are excluded from new exams. */
  active?: boolean;
  theme: { name: string; weight: number; orderKey: number };
}

export interface OralDeleteQuestionResult {
  ok: true;
  id: string;
  /** True when the question was kept for history and only deactivated. */
  archived: boolean;
  /** True when the question row was physically removed. */
  deleted: boolean;
}

export type OralRating = "richtig" | "teilweise richtig" | "falsch";

/** Editable fields of a pool question. `excelId`, `nr`, `source` and `checked`
 *  are server-owned and deliberately not part of the input. */
export interface OralQuestionInput {
  themeId: string;
  question: string;
  answer: string;
}

/** Per-theme weighted result, computed server-side from the stored ratings. */
export interface OralThemeBreakdown {
  themeName: string;
  weight: number;
  asked: number;
  achieved: number;
  percent: number;
  contribution: number;
}

export interface OralExamQuestion {
  id: string;
  examId: string;
  questionId: string;
  orderKey: number;
  themeName: string;
  weight: number;
  /**
   * Display percentage of the snapshotted theme weight, computed by the
   * backend. New exams store integer units (2/1), so `weight` alone must not
   * be rendered as a percentage.
   */
  weightPercent?: number;
  rating: OralRating | null;
  /** Examiner note (Prüferkommentar); null when none was written. */
  note: string | null;
  /** The candidate's documented answer; null when none was written down. */
  candidateAnswer: string | null;
  /**
   * The question as it was asked. `question`/`answer` are the FROZEN snapshot
   * taken when the exam was created (the backend resolves the snapshot and
   * falls back to the pool row for pre-snapshot exams), so a later pool edit
   * cannot change what a historical exam shows.
   */
  question: { excelId: string; question: string; answer: string | null; source: string | null };
}

/** The question that was replaced away, kept by the backend for audit. */
export interface OralReplacedQuestion {
  questionId: string;
  excelId: string;
  questionText: string;
  answerText: string | null;
  rating: OralRating | null;
  points: number;
  note: string | null;
  candidateAnswer: string | null;
}

export interface OralReplaceQuestionResult {
  ok: true;
  item: OralExamQuestion;
  replaced: OralReplacedQuestion;
}

export type OralExamStatusFilter = "all" | "completed" | "active";

export interface OralExam {
  id: string;
  candidateId: string;
  candidate: { id: string; name: string };
  examDate: string | null;
  examiner: string | null;
  status: "draft" | "in_progress" | "completed";
  /** Absolute server timestamps for the running 15-minute timer. */
  startedAt?: string | null;
  expiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  maxPoints: number;
  totalPoints: number;
  percent: number;
  result: "Bestanden" | "Nicht bestanden" | null;
  /** Weighted per-theme breakdown (percentage model), served by the backend. */
  breakdown?: OralThemeBreakdown[];
  items?: OralExamQuestion[];
}

// ── auth / users ───────────────────────────────────────────────────────────

export type UserRole = "admin" | "examiner";

export interface AuthUser {
  id: string | null;
  username: string;
  role: UserRole;
  active: boolean;
  /** Server-derived default for the examiner field of a new oral exam. */
  examinerName?: string | null;
}

export interface ManagedUser {
  id: string;
  username: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  disabledAt: string | null;
}

export interface OralExamScore {
  id: string;
  maxPoints: number;
  totalPoints: number;
  percent: number;
  result: "Bestanden" | "Nicht bestanden" | null;
  status: "draft" | "in_progress" | "completed";
}

export interface OralCreateInput {
  candidateName: string;
  examDate?: string | null;
  examiner?: string | null;
  status?: "draft" | "in_progress" | "completed";
}

export interface OralUpdateInput {
  examDate?: string | null;
  examiner?: string | null;
  status?: "draft" | "in_progress" | "completed";
}

export interface OralRateInput {
  rating?: OralRating | null;
  note?: string | null;
  /** The candidate's own answer, as documented during the exam. */
  candidateAnswer?: string | null;
}

export interface AdminStatus {
  lastSuccess: ImportRun | null;
  lastAttempt: ImportRun | null;
  scheduler: SchedulerStatus;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    // Same-origin cookie session must ride along with every API call.
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!res.ok) {
    const msg =
      (body && typeof body === "object" && "error" in (body as object)
        ? String((body as ApiError).error)
        : null) || "Die Daten konnten momentan nicht geladen werden.";
    throw new ApiClientError(msg, res.status);
  }
  return body as T;
}

export class ApiClientError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
  }
}

export interface IhkListParams {
  page?: number;
  limit?: number;
  bundesland?: string;
  skp?: string;
  writtenForm?: string;
  writtenResultImmediate?: string;
  sameDay?: string;
  intervalWrittenOral?: string;
  groupFormat?: string;
  sort?: string;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "" && v !== null) usp.set(k, String(v));
  }
  const s = usp.toString();
  return s ? `?${s}` : "";
}

export const api = {
  health: () =>
    request<{ status: string; database: string; timestamp: string; version: string }>("/api/health"),

  // ── auth ────────────────────────────────────────────────────────────────
  login: (username: string, password: string) =>
    request<{ user: AuthUser }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ ok: true }>("/api/auth/logout", { method: "POST" }),
  me: () => request<{ user: AuthUser }>("/api/auth/me"),

  // ── user management (admin) ─────────────────────────────────────────────
  users: () => request<{ data: ManagedUser[] }>("/api/users"),
  createUser: (input: { username: string; password: string; role: UserRole }) =>
    request<{ user: ManagedUser }>("/api/users", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateUser: (
    id: string,
    input: { password?: string; active?: boolean; role?: UserRole },
  ) =>
    request<{ user: ManagedUser }>(`/api/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  deleteUser: (id: string) =>
    request<{ user: ManagedUser }>(`/api/users/${id}`, { method: "DELETE" }),

  importStatus: () => request<ImportStatus>("/api/import/status"),
  importRuns: (page = 1, limit = 20) =>
    request<Paginated<ImportRun>>(`/api/import/runs${buildQuery({ page, limit })}`),

  ihkList: (params: IhkListParams = {}) =>
    request<Paginated<IhkLocation>>(
      `/api/ihk${buildQuery(params as Record<string, string | number | undefined>)}`,
    ),
  ihkSearch: (q: string, page = 1, limit = 50) =>
    request<Paginated<IhkLocation>>(`/api/ihk/search${buildQuery({ q, page, limit })}`),
  ihkDetail: (id: string) => request<IhkDetail>(`/api/ihk/${id}`),

  sheets: (page = 1, limit = 50, sheetType?: string) =>
    request<Paginated<SheetMeta>>(`/api/sheets${buildQuery({ page, limit, sheetType })}`),

  questions: (
    page = 1,
    limit = 50,
    q?: string,
    category?: string,
    difficulty?: string,
    cluster?: string,
  ) =>
    request<Paginated<Question>>(
      `/api/questions${buildQuery({ page, limit, q, category, difficulty, cluster })}`,
    ),
  caseExamples: (page = 1, limit = 50, q?: string, category?: string, cluster?: string) =>
    request<Paginated<CaseExample>>(`/api/case-examples${buildQuery({ page, limit, q, category, cluster })}`),

  // ── admin (session-authenticated) ───────────────────────────────────────
  adminStatus: () => request<AdminStatus>("/api/admin/status"),
  adminScheduler: () => request<SchedulerStatus>("/api/admin/scheduler"),
  triggerImport: () =>
    request<{ message: string; runId?: string }>("/api/admin/import", { method: "POST" }),

  // ── Oral exam (Phase 8) ──────────────────────────────────────────────────
  oralThemes: () => request<{ data: OralTheme[] }>("/api/oral/themes"),
  oralPool: (page = 1, limit = 300, q?: string, themeId?: string) =>
    request<Paginated<OralQuestion>>(
      `/api/oral/pool${buildQuery({ page, limit, q, themeId })}`,
    ),
  oralCreateQuestion: (input: OralQuestionInput) =>
    request<OralQuestion>("/api/oral/pool", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  oralUpdateQuestion: (id: string, input: OralQuestionInput) =>
    request<OralQuestion>(`/api/oral/pool/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  oralDeleteQuestion: (id: string) =>
    request<OralDeleteQuestionResult>(`/api/oral/pool/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  oralExams: (page = 1, limit = 50, status?: OralExamStatusFilter) =>
    request<Paginated<OralExam>>(
      `/api/oral/exams${buildQuery({ page, limit, status })}`,
    ),
  oralExam: (id: string) => request<OralExam>(`/api/oral/exams/${id}`),
  oralExamScore: (id: string) => request<OralExamScore>(`/api/oral/exams/${id}/score`),

  /** PDF URL of a completed exam. `download` selects attachment disposition. */
  oralExamPdfUrl: (id: string, download = false) =>
    `/api/oral/exams/${encodeURIComponent(id)}/pdf${download ? "?disposition=attachment" : ""}`,

  oralCreateExam: (input: OralCreateInput) =>
    request<{ examId: string }>("/api/oral/exams", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  oralRateQuestion: (examId: string, order: number, input: OralRateInput) =>
    request<{ ok: true }>(`/api/oral/exams/${examId}/questions/${order}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  oralReplaceQuestion: (examId: string, order: number) =>
    request<OralReplaceQuestionResult>(
      `/api/oral/exams/${encodeURIComponent(examId)}/questions/${order}/replace`,
      { method: "POST" },
    ),
  oralCompleteExam: (examId: string) =>
    request<{ ok: true }>(`/api/oral/exams/${examId}/complete`, { method: "POST" }),
  oralUpdateExam: (examId: string, input: OralUpdateInput) =>
    request<{ ok: true }>(`/api/oral/exams/${examId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  /** Delete an exam. `confirm` is required by the API as an explicit intent flag. */
  oralDeleteExam: (examId: string) =>
    request<{ ok: true; deletedItems: number; deletedCandidates: string[] }>(
      `/api/oral/exams/${examId}?confirm=true`,
      { method: "DELETE" },
    ),
  oralSeedPool: () =>
    request<{ message: string; themes: number; questions: number }>("/api/oral/seed", {
      method: "POST",
    }),
};
