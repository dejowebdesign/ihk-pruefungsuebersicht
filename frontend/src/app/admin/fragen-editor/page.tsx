"use client";
// Admin question editor for the oral exam pool (OralQuestion).
//
// Two work areas: create a new question, and find/edit an existing one. Only
// the three editable fields are ever sent to the server; `excelId`, `nr`,
// `source` and `checked` stay server-owned. Exam snapshots are never touched by
// a pool edit (the backend stores the wording on every OralExamQuestion).

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  api,
  ApiClientError,
  type OralQuestion,
  type OralTheme,
  type Paginated,
} from "@/lib/api";
import { ErrorState } from "@/components/States";
import { ConfirmDialog } from "@/components/ConfirmDialog";

const PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 300;

interface FormState {
  themeId: string;
  question: string;
  answer: string;
}

const EMPTY_FORM: FormState = { themeId: "", question: "", answer: "" };

function formFromQuestion(q: OralQuestion): FormState {
  return { themeId: q.themeId, question: q.question, answer: q.answer ?? "" };
}

function sameForm(a: FormState, b: FormState): boolean {
  return a.themeId === b.themeId && a.question === b.question && a.answer === b.answer;
}

type PendingSwitch = { kind: "select"; question: OralQuestion } | { kind: "new" } | null;

export default function FragenEditorPage() {
  const [themes, setThemes] = useState<OralTheme[]>([]);
  const [themesLoading, setThemesLoading] = useState(true);
  const [themesError, setThemesError] = useState<string | null>(null);

  const [pool, setPool] = useState<Paginated<OralQuestion> | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [themeFilter, setThemeFilter] = useState("");
  const [page, setPage] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);

  const [selected, setSelected] = useState<OralQuestion | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch>(null);
  const [pendingDelete, setPendingDelete] = useState<OralQuestion | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const baseline = selected ? formFromQuestion(selected) : EMPTY_FORM;
  const dirty = !sameForm(form, baseline);

  const loadThemes = useCallback(async () => {
    setThemesLoading(true);
    setThemesError(null);
    try {
      const res = await api.oralThemes();
      setThemes(res.data);
    } catch (e: unknown) {
      setThemesError(
        e instanceof ApiClientError ? e.message : "Themenbereiche konnten nicht geladen werden.",
      );
    } finally {
      setThemesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadThemes();
  }, [loadThemes]);

  // Only the latest request may write state: a slow response for an older
  // search must not overwrite the result of the current one.
  const requestId = useRef(0);
  const loadPool = useCallback(async () => {
    const id = ++requestId.current;
    setListLoading(true);
    setListError(null);
    try {
      const res = await api.oralPool(
        page,
        PAGE_SIZE,
        query || undefined,
        themeFilter || undefined,
      );
      if (requestId.current === id) setPool(res);
    } catch (e: unknown) {
      if (requestId.current === id) {
        setPool(null);
        setListError(e instanceof ApiClientError ? e.message : "Fragen konnten nicht geladen werden.");
      }
    } finally {
      if (requestId.current === id) setListLoading(false);
    }
  }, [page, query, themeFilter, refreshKey]);

  useEffect(() => {
    void loadPool();
  }, [loadPool]);

  // Debounced free-text search: keeps typing responsive while the (paged)
  // request only fires once the user pauses.
  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
      setQuery(searchInput.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Browser-level guard for a reload/tab close with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    function onBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  function applySelection(q: OralQuestion) {
    setSelected(q);
    setForm(formFromQuestion(q));
    setFormError(null);
    setNotice(null);
  }

  function resetForm() {
    setSelected(null);
    setForm(EMPTY_FORM);
    setFormError(null);
  }

  function requestSelect(q: OralQuestion) {
    if (selected?.id === q.id) return;
    if (dirty) {
      setPendingSwitch({ kind: "select", question: q });
      return;
    }
    applySelection(q);
  }

  function requestNew() {
    if (dirty) {
      setPendingSwitch({ kind: "new" });
      return;
    }
    resetForm();
  }

  function confirmSwitch() {
    if (pendingSwitch?.kind === "select") applySelection(pendingSwitch.question);
    else resetForm();
    setPendingSwitch(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setNotice(null);
    const themeId = form.themeId.trim();
    const question = form.question.trim();
    const answer = form.answer.trim();
    if (!themeId) return setFormError("Bitte einen Themenbereich auswählen.");
    if (!question) return setFormError("Bitte eine Prüfungsfrage eingeben.");
    if (!answer) return setFormError("Bitte eine Musterantwort / einen Erwartungshorizont eingeben.");

    setSaving(true);
    try {
      if (selected) {
        const updated = await api.oralUpdateQuestion(selected.id, { themeId, question, answer });
        setSelected(updated);
        setForm(formFromQuestion(updated));
        setNotice(`Frage ${updated.excelId} wurde gespeichert.`);
        setPage(1);
        setRefreshKey((k) => k + 1);
      } else {
        const created = await api.oralCreateQuestion({ themeId, question, answer });
        setSelected(null);
        setForm(EMPTY_FORM);
        // Narrow the list to the new entry so it is visible immediately, even
        // in a pool of several hundred questions.
        setSearchInput(created.excelId);
        setQuery(created.excelId);
        setThemeFilter("");
        setPage(1);
        setRefreshKey((k) => k + 1);
        setNotice(`Frage ${created.excelId} wurde angelegt und in der Liste angezeigt.`);
      }
    } catch (e: unknown) {
      setFormError(
        e instanceof ApiClientError
          ? e.message
          : selected
            ? "Die Frage konnte nicht gespeichert werden."
            : "Die Frage konnte nicht angelegt werden.",
      );
    } finally {
      setSaving(false);
    }
  }

  function requestDelete(q: OralQuestion) {
    setDeleteError(null);
    setNotice(null);
    setPendingDelete(q);
  }

  async function confirmDelete() {
    const question = pendingDelete;
    if (!question) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const result = await api.oralDeleteQuestion(question.id);
      setPendingDelete(null);
      if (selected?.id === question.id) resetForm();
      // Removing the last row of a later page would leave an empty page.
      if (pool?.data.length === 1 && page > 1) setPage((p) => p - 1);
      else setRefreshKey((k) => k + 1);
      setNotice(
        result.archived
          ? `Frage ${question.excelId} wurde archiviert und wird bei neuen Prüfungen nicht mehr verwendet.`
          : `Frage ${question.excelId} wurde gelöscht.`,
      );
    } catch (e: unknown) {
      setPendingDelete(null);
      setDeleteError(
        e instanceof ApiClientError ? e.message : "Die Frage konnte nicht gelöscht werden.",
      );
    } finally {
      setDeleting(false);
    }
  }

  const totalPages = pool?.pagination.totalPages ?? 1;

  return (
    <div className="container" style={{ paddingTop: 32 }}>
      <div className="section-h">
        <div>
          <h1 className="section-h__title">Fragen-Editor</h1>
          <p className="muted">
            Prüfungsfragen der mündlichen Sachkundeprüfung anlegen und bearbeiten.
          </p>
        </div>
        <Link className="btn btn--ghost" href="/admin">
          ← Zur Verwaltung
        </Link>
      </div>

      {notice && (
        <p className="inline-notice" role="status">
          {notice}
        </p>
      )}
      {deleteError && (
        <p className="state" role="alert" style={{ padding: 10 }}>
          {deleteError}
        </p>
      )}

      {themesError && <ErrorState message={themesError} onRetry={() => void loadThemes()} />}

      <div className="editor-grid">
        <form
          className="admin-card editor-form"
          onSubmit={submit}
          aria-label={selected ? "Frage bearbeiten" : "Neue Frage erstellen"}
          noValidate
        >
          <div className="editor-form__head">
            <h3>{selected ? "Frage bearbeiten" : "Neue Frage erstellen"}</h3>
            {selected && <span className="badge-soft">{selected.excelId}</span>}
          </div>

          <div className="oral-field">
            <label htmlFor="editor-theme">Themenbereich *</label>
            <select
              id="editor-theme"
              value={form.themeId}
              onChange={(e) => setForm((f) => ({ ...f, themeId: e.target.value }))}
              disabled={themesLoading}
              required
            >
              <option value="">
                {themesLoading ? "Themenbereiche werden geladen …" : "Bitte wählen …"}
              </option>
              {themes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div className="oral-field">
            <label htmlFor="editor-question">Prüfungsfrage *</label>
            <textarea
              id="editor-question"
              rows={4}
              value={form.question}
              onChange={(e) => setForm((f) => ({ ...f, question: e.target.value }))}
              placeholder="Formulierung der Prüfungsfrage"
              required
            />
          </div>

          <div className="oral-field">
            <label htmlFor="editor-answer">Musterantwort / Erwartungshorizont *</label>
            <textarea
              id="editor-answer"
              rows={6}
              value={form.answer}
              onChange={(e) => setForm((f) => ({ ...f, answer: e.target.value }))}
              placeholder="Antwortstichpunkte / Erwartungshorizont"
              required
            />
          </div>

          {formError && (
            <p className="state" role="alert" style={{ padding: 10 }}>
              {formError}
            </p>
          )}

          <div className="editor-form__actions">
            <button className="btn btn--primary" type="submit" disabled={saving || themesLoading}>
              {saving ? "Speichern …" : selected ? "Änderungen speichern" : "Frage anlegen"}
            </button>
            {selected && (
              <button
                type="button"
                className="btn btn--ghost"
                onClick={requestNew}
                disabled={saving}
              >
                Neue Frage
              </button>
            )}
          </div>
        </form>

        <section className="admin-card editor-list" aria-labelledby="pool-heading">
          <div className="editor-list__head">
            <h3 id="pool-heading">Fragenpool</h3>
            {pool && <span className="muted">{pool.pagination.total} Fragen</span>}
          </div>

          <div className="editor-filterbar">
            <div className="oral-field">
              <label htmlFor="pool-search">Suche in Frage, Musterantwort oder ID</label>
              <input
                id="pool-search"
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Suchbegriff …"
              />
            </div>
            <div className="oral-field">
              <label htmlFor="pool-theme">Themenbereich</label>
              <select
                id="pool-theme"
                value={themeFilter}
                onChange={(e) => {
                  setThemeFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Alle Themenbereiche</option>
                {themes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {listLoading ? (
            <p className="muted" role="status">
              Fragen werden geladen …
            </p>
          ) : listError ? (
            <ErrorState message={listError} onRetry={() => void loadPool()} />
          ) : !pool || pool.data.length === 0 ? (
            <p className="state" role="status">
              Keine Fragen gefunden. Passe Suche oder Themenfilter an.
            </p>
          ) : (
            <ul className="editor-items" aria-label="Fragen im Fragenpool">
              {pool.data.map((q) => {
                const active = selected?.id === q.id;
                return (
                  <li key={q.id} className="editor-item-row">
                    <button
                      type="button"
                      className={`editor-item${active ? " editor-item--active" : ""}`}
                      aria-current={active ? "true" : undefined}
                      onClick={() => requestSelect(q)}
                    >
                      <span className="editor-item__meta">
                        <span className="badge-soft">{q.excelId}</span>
                        <span>{q.theme.name}</span>
                        {active && <span className="editor-item__active">Ausgewählt</span>}
                      </span>
                      <span className="editor-item__question">{q.question}</span>
                    </button>
                    <button
                      type="button"
                      className="editor-item__delete"
                      aria-label={`Frage ${q.excelId} löschen`}
                      title="Frage löschen"
                      onClick={() => requestDelete(q)}
                      disabled={deleting}
                    >
                      <svg
                        width="17"
                        height="17"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M3 6h18" />
                        <path d="M8 6V4h8v2" />
                        <path d="M19 6l-1 14H6L5 6" />
                        <path d="M10 11v6M14 11v6" />
                      </svg>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {pool && totalPages > 1 && (
            <div className="editor-pager">
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || listLoading}
              >
                ← Zurück
              </button>
              <span className="muted">
                Seite {pool.pagination.page} von {totalPages}
              </span>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages || listLoading}
              >
                Weiter →
              </button>
            </div>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={pendingSwitch !== null}
        title="Ungespeicherte Änderungen"
        confirmLabel="Änderungen verwerfen"
        onConfirm={confirmSwitch}
        onCancel={() => setPendingSwitch(null)}
        message={
          <>
            <p>
              Die aktuelle Frage enthält ungespeicherte Änderungen. Beim Wechsel werden diese
              verworfen.
            </p>
            <p className="modal__hint">
              Speichere die Änderungen zuerst, wenn sie erhalten bleiben sollen.
            </p>
          </>
        }
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        danger
        busy={deleting}
        title="Frage löschen?"
        confirmLabel="Löschen"
        cancelLabel="Abbrechen"
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
        message={
          <>
            <p>Möchtest du diese Frage wirklich löschen?</p>
            <p>
              <strong>{pendingDelete?.question}</strong>
            </p>
            <p className="modal__hint">
              Bereits verwendete Fragen werden archiviert und bleiben in bestehenden Prüfungen
              erhalten. Sie werden bei neuen Prüfungen nicht mehr gezogen.
            </p>
          </>
        }
      />
    </div>
  );
}
