"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiClientError, type Paginated, type OralExam } from "@/lib/api";
import { ErrorState } from "@/components/States";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Pagination } from "@/components/Pagination";
import { useIdentity } from "@/lib/use-identity";
import { canManageExams, examinerNameFor } from "@/lib/auth";

const COMPLETED_PAGE_SIZE = 10;
const ACTIVE_PAGE_SIZE = 50;

function statusLabel(s: string): string {
  if (s === "completed") return "Abgeschlossen";
  if (s === "in_progress") return "In Prüfung";
  return "Entwurf";
}

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString("de-DE") : "—";
}

export default function OralExamsPage() {
  const router = useRouter();
  const { user } = useIdentity();
  // Both roles run exams; `canManageExams` is the shared presentation mirror of
  // the server-side `requireStaff` guard.
  const canManage = canManageExams(user?.role);

  const [active, setActive] = useState<Paginated<OralExam> | null>(null);
  const [completed, setCompleted] = useState<Paginated<OralExam> | null>(null);
  const [completedPage, setCompletedPage] = useState(1);
  const [activeLoading, setActiveLoading] = useState(true);
  const [completedLoading, setCompletedLoading] = useState(true);
  const [activeError, setActiveError] = useState<string | null>(null);
  const [completedError, setCompletedError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [examiner, setExaminer] = useState("");
  const examinerTouched = useRef(false);
  const defaultExaminer = examinerNameFor(user);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Prefill once the identity is known (cache first, then the server-confirmed
  // session). A value the user has typed is never overwritten by a refresh.
  useEffect(() => {
    if (!examinerTouched.current) setExaminer(defaultExaminer);
  }, [defaultExaminer]);

  // Pending deletion, held until the user confirms in the dialog.
  const [pendingDelete, setPendingDelete] = useState<OralExam | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadActive = useCallback(async () => {
    setActiveLoading(true);
    setActiveError(null);
    try {
      setActive(await api.oralExams(1, ACTIVE_PAGE_SIZE, "active"));
    } catch (e: unknown) {
      setActiveError(
        e instanceof ApiClientError
          ? e.message
          : "Laufende Prüfungen konnten nicht geladen werden.",
      );
      setActive(null);
    } finally {
      setActiveLoading(false);
    }
  }, []);

  const loadCompleted = useCallback(async (targetPage: number) => {
    setCompletedLoading(true);
    setCompletedError(null);
    try {
      let res = await api.oralExams(targetPage, COMPLETED_PAGE_SIZE, "completed");
      // After a delete or a status change the requested page can fall past the
      // end of the list. Clamp to the last real page instead of showing an
      // empty table with an impossible page number.
      const lastPage = Math.max(1, res.pagination.totalPages);
      if (targetPage > lastPage) {
        res = await api.oralExams(lastPage, COMPLETED_PAGE_SIZE, "completed");
        setCompletedPage(lastPage);
      }
      setCompleted(res);
    } catch (e: unknown) {
      setCompletedError(
        e instanceof ApiClientError
          ? e.message
          : "Abgeschlossene Prüfungen konnten nicht geladen werden.",
      );
      setCompleted(null);
    } finally {
      setCompletedLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadActive();
  }, [loadActive]);

  useEffect(() => {
    void loadCompleted(completedPage);
  }, [loadCompleted, completedPage]);

  async function createExam(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError("Bitte einen Prüflingsnamen eingeben.");
      return;
    }
    setCreating(true);
    try {
      const res = await api.oralCreateExam({
        candidateName: trimmed,
        examDate: date || null,
        examiner: examiner.trim() || null,
        status: "in_progress",
      });
      router.push(`/muendliche-pruefung/${res.examId}`);
    } catch (e: unknown) {
      setFormError(
        e instanceof ApiClientError ? e.message : "Prüfung konnte nicht erstellt werden.",
      );
    } finally {
      setCreating(false);
    }
  }

  function requestDelete(exam: OralExam) {
    setDeleteError(null);
    setNotice(null);
    setPendingDelete(exam);
  }

  async function confirmDelete() {
    const exam = pendingDelete;
    if (!exam) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await api.oralDeleteExam(exam.id);
      setPendingDelete(null);
      setNotice(
        `Prüfung von ${exam.candidate.name} wurde gelöscht (${res.deletedItems} Einträge).`,
      );
      // Refresh the list that contained the row. `loadCompleted` also clamps
      // an out-of-range page when the last row of the last page was removed.
      if (exam.status === "completed") {
        await loadCompleted(completedPage);
      } else {
        await loadActive();
      }
    } catch (e: unknown) {
      setDeleteError(
        e instanceof ApiClientError ? e.message : "Die Prüfung konnte nicht gelöscht werden.",
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="oral-page">
      <div className="oral-hero">
        <h1>Mündliche Prüfung</h1>
        <p>
          Digitale Durchführung, Bewertung und Auswertung einer mündlichen
          §34a-Sachkundeprüfung.
        </p>
      </div>

      {canManage && (
        <form className="oral-card oral-toolbar" onSubmit={createExam} aria-label="Neue Prüfung erstellen">
          <div className="oral-field">
            <label htmlFor="oral-name">Prüfling (Name) *</label>
            <input id="oral-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Max Mustermann" required />
          </div>
          <div className="oral-field">
            <label htmlFor="oral-date">Prüfungsdatum</label>
            <input id="oral-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="oral-field">
            <label htmlFor="oral-examiner">Prüfer/in</label>
            <input
              id="oral-examiner"
              value={examiner}
              onChange={(e) => {
                examinerTouched.current = true;
                setExaminer(e.target.value);
              }}
              placeholder="wird automatisch vorbelegt"
            />
          </div>
          <button className="btn btn--primary" type="submit" disabled={creating}>
            {creating ? "Erstelle …" : "+ Neue Prüfung"}
          </button>
        </form>
      )}

      {formError && (
        <p className="state" role="alert" style={{ padding: 12 }}>
          {formError}
        </p>
      )}
      {notice && (
        <p className="inline-notice" role="status">
          {notice}
        </p>
      )}
      {deleteError && (
        <p className="state" role="alert" style={{ padding: 12 }}>
          {deleteError}
        </p>
      )}

      <h2 style={{ marginTop: 28, marginBottom: 12 }}>Laufende Prüfungen</h2>

      {activeLoading ? (
        <div className="oral-card">Lade laufende Prüfungen …</div>
      ) : activeError ? (
        <ErrorState message={activeError} onRetry={loadActive} />
      ) : !active || active.data.length === 0 ? (
        <div className="oral-card">
          Keine laufenden Prüfungen. Erstelle oben eine neue Prüfung.
        </div>
      ) : (
        <ExamTable
          exams={active.data}
          ariaLabel="Laufende Prüfungen"
          dateLabel="Datum"
          dateOf={(exam) => exam.examDate}
          canManage={canManage}
          onDelete={requestDelete}
        />
      )}

      <h2 style={{ marginTop: 32, marginBottom: 12 }}>Abgeschlossene Prüfungen</h2>

      {completedLoading ? (
        <div className="oral-card">Lade abgeschlossene Prüfungen …</div>
      ) : completedError ? (
        <ErrorState message={completedError} onRetry={() => loadCompleted(completedPage)} />
      ) : !completed || completed.data.length === 0 ? (
        <div className="oral-card">Noch keine abgeschlossenen Prüfungen vorhanden.</div>
      ) : (
        <>
          <ExamTable
            exams={completed.data}
            ariaLabel="Abgeschlossene Prüfungen"
            dateLabel="Abgeschlossen"
            dateOf={(exam) => exam.completedAt}
            canManage={canManage}
            onDelete={requestDelete}
            showExaminer
          />
          <Pagination
            page={completed.pagination.page}
            totalPages={completed.pagination.totalPages}
            total={completed.pagination.total}
            limit={completed.pagination.limit}
            onPage={setCompletedPage}
            itemLabel="Prüfungen"
            showPageInfo
            prevLabel="Vorherige Seite"
            nextLabel="Nächste Seite"
          />
        </>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        danger
        busy={deleting}
        title="Prüfung löschen?"
        confirmLabel="Löschen"
        cancelLabel="Abbrechen"
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
        message={
          <>
            <p>
              Die Prüfung von <strong>{pendingDelete?.candidate.name}</strong> und alle zugehörigen
              Bewertungen werden endgültig entfernt.
            </p>
            <p className="modal__hint">
              Der Fragenpool bleibt unverändert. Diese Aktion kann nicht rückgängig gemacht werden.
            </p>
          </>
        }
      />
    </div>
  );
}

function ExamTable({
  exams,
  ariaLabel,
  dateLabel,
  dateOf,
  canManage,
  onDelete,
  showExaminer = false,
}: {
  exams: OralExam[];
  ariaLabel: string;
  dateLabel: string;
  dateOf: (exam: OralExam) => string | null;
  canManage: boolean;
  onDelete: (exam: OralExam) => void;
  showExaminer?: boolean;
}) {
  return (
    <div className="oral-card" style={{ padding: 0 }}>
      <div className="table-scroll">
        <table className="oral-table" aria-label={ariaLabel}>
          <thead>
            <tr>
              <th>Prüfling</th>
              {showExaminer && <th>Dozent / Prüfer</th>}
              <th>{dateLabel}</th>
              <th>Ergebnis</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {exams.map((exam) => (
              <tr key={exam.id}>
                <td>{exam.candidate.name}</td>
                {showExaminer && (
                  <td className="oral-examiner">
                    {exam.examiner?.trim() || <span className="muted">Nicht hinterlegt</span>}
                  </td>
                )}
                <td>{formatDate(dateOf(exam))}</td>
                <td>
                  {exam.status === "completed" && exam.result ? (
                    <>
                      <strong>{Math.round(exam.percent)} %</strong>{" "}
                      <span className={`oral-status oral-status--${exam.result === "Bestanden" ? "pass" : "fail"}`}>
                        {exam.result}
                      </span>
                    </>
                  ) : (
                    "—"
                  )}
                </td>
                <td>
                  <span className={`oral-status oral-status--${exam.status}`}>{statusLabel(exam.status)}</span>
                </td>
                <td>
                  <div className="oral-row-actions">
                    <Link className="btn btn--ghost btn--sm" href={`/muendliche-pruefung/${exam.id}`}>
                      {exam.status === "completed" ? "Ansehen" : "Fortsetzen"}
                    </Link>
                    {exam.status === "completed" && (
                      <>
                        <a
                          className="btn btn--ghost btn--sm"
                          href={api.oralExamPdfUrl(exam.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          PDF öffnen
                        </a>
                        <a className="btn btn--ghost btn--sm" href={api.oralExamPdfUrl(exam.id, true)}>
                          PDF herunterladen
                        </a>
                      </>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        className="btn btn--danger-ghost btn--sm"
                        onClick={() => onDelete(exam)}
                      >
                        Löschen
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
