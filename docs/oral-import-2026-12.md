# Oral question import — `Extrahierte_Pruefungsfragen.xlsx` (2026-12)

## Source

| | |
|---|---|
| File | `Extrahierte_Pruefungsfragen.xlsx` |
| SHA-256 | `2d8f3ebc229ac335f296a2c3848109f65b5af02182eb9542c85e3b7c13d674c7` |
| Sheets | `Übersicht`, `Alle Fragen` (298 data rows), `DBA Fragen` (200 data rows) |
| Total source rows | 498 |
| Exact-unique questions | 393 |

The workbook is user-supplied and is **not committed** to the repository. The
machine-readable audit trail is
`backend/prisma/seed/oral-import-2026-12-classification.json`: it contains one
record for every source row, including the source question and answer, the
duplicate decision, the matched pool/source row, and the new `excelId` when the
row was imported.

## Reconciliation method

1. Normalise question text for comparison only (NFC, case folding, punctuation
   and whitespace collapsed). Stored text is copied from the workbook verbatim
   apart from trimming the outer whitespace.
2. Collapse exact duplicate rows inside the workbook. The `Alle Fragen` copy is
   preferred as the canonical row; the other copies are marked
   `DUPLICATE_EXACT_WITHIN_EXCEL`.
3. Compare every canonical question with the existing 431-row pool:
   - exact question text → `DUPLICATE_EXACT`;
   - same learning content with different wording → `DUPLICATE_CONTENT`.
4. Review near-duplicates by question text, answer text, legal basis and actual
   learning content. The conservative rule was applied: if the pool already
   teaches the same content, the Excel row was not imported again.
5. Map the remaining rows to the existing eight themes using the source
   `Fachgebiet`, not the sometimes-mixed source `Themenbereich`.

### Theme mapping

| Source `Fachgebiet` | Existing theme |
|---|---|
| `BGB` | Bürgerliches Gesetzbuch / Jedermannsrechte |
| `Strafrecht` | Straf- und Verfahrensrecht |
| `UMM` | Umgang mit Menschen / Deeskalation |
| `RÖSO`, `Gewerberecht` | Recht der oeffentlichen Sicherheit und Ordnung einschliesslich Gewerberecht |
| `Datenschutz` | Datenschutzrecht |
| `Unfallverhütung` | Unfallverhuetungsvorschriften |
| `Waffenrecht` | Umgang mit Waffen |
| `Sicherheitstechnik`, `Brandschutz` | Grundlagen der Sicherheitstechnik |

`Brandschutz` is mapped to **Grundlagen der Sicherheitstechnik** because the
existing pool already keeps its fire-protection questions there
(`Sicherheitstechnik-29` … `-38`, `-45`, `-48` … `-51`). No theme was renamed,
merged or added.

## Result

| Category | Rows |
|---|---:|
| `NEW` — imported | **173** |
| `DUPLICATE_CONTENT` — same content already in the pool | 203 |
| `DUPLICATE_EXACT_WITHIN_EXCEL` — exact duplicate workbook row | 105 |
| `DUPLICATE_EXACT` — exact question already in the pool | 17 |
| **Total** | **498** |

Pool size: **431 → 604**.

### Imported questions per theme

| Theme | New | New `excelId` range |
|---|---:|---|
| Bürgerliches Gesetzbuch / Jedermannsrechte | 9 | `BGB-45` … `BGB-53` |
| Straf- und Verfahrensrecht | 16 | `StGB-105` … `StGB-120` |
| Umgang mit Menschen / Deeskalation | 27 | `UmM-53` … `UmM-79` |
| Recht der oeffentlichen Sicherheit und Ordnung einschliesslich Gewerberecht | 23 | `RdOesO-36` … `RdOesO-46`, `Gewerberecht-27` … `Gewerberecht-38` |
| Datenschutzrecht | 11 | `Datenschutz-46` … `Datenschutz-56` |
| Unfallverhuetungsvorschriften | 31 | `UVV-12` … `UVV-42` |
| Umgang mit Waffen | 14 | `UmW-61` … `UmW-74` |
| Grundlagen der Sicherheitstechnik | 42 | `Sicherheitstechnik-55` … `Sicherheitstechnik-96` |

## Data-integrity guarantees

- The pre-existing 431 rows are **byte-for-byte unchanged**. The test suite pins
  their SHA-256 (`8e5cb71d…`) and the append-only order.
- New rows are appended; no existing `excelId`, `nr`, `quelle`, `geprueft`,
  question or answer was rewritten.
- New rows use `nr: null`, `quelle: "Extrahierte_Pruefungsfragen.xlsx"` and
  `geprueft: null`.
- No new row is an exact duplicate of an existing pool question, and no two new
  rows have the same question text.
- No theme, weight, exam, `OralExamQuestion` snapshot, rating or 13-question
  draw was changed. Existing exams continue to read their stored snapshots;
  only future draws can use the new questions.
- `ensureOralPoolSeeded` is content-comparing, so the new rows also reach an
  already-populated production database on the next start without deleting or
  rewriting existing rows.

## Deliberate review decisions

- `Was ist der Widerstandswert?` was kept as new even though the pool has
  `Was ist die Widerstandszeit?`; the answers explicitly distinguish the
  resistance value/class from the resistance time.
- `Was sind SRS Waffen?` was kept as a definition; the pool only lists the SRS
  types under the PTB question.
- Application/case questions were kept when the pool only had the abstract
  definition (e.g. `Wann darf ein Besitzdiener Besitzwehr oder Besitzkehr
  ausüben?`, `Wie reagiert eine Wachperson auf einen Alarm einer
  Einbruchmeldeanlage?`).
- Questions that were only a rewording of an existing pool question were not
  imported, even when the answer was longer (e.g. `Nennen Sie vier Grundsätze
  für die Verarbeitung personenbezogener Daten.` vs `Datenschutz-43`).
- One source question (`Was ist der Unterschied zwischen einer drohenden und
  einer gegenwärtigen Gefahr`) has no question mark in the workbook; the text
  is preserved as-is.

## Verification

- `backend/tests/oral-import-2026-12.test.ts` — 11 tests: full classification
  coverage, append-only baseline, verbatim text, theme mapping, unique IDs,
  exact-duplicate guard, per-theme distribution.
- `backend/tests/oral-question-quality.test.ts` — updated fingerprint and UVV
  ID continuity (`UVV-01` … `UVV-11` intact, `UVV-12` … `UVV-42` appended).
- `backend/tests/oral-service.test.ts` and `oral-pdf-delete.test.ts` — pool
  count updated to 604.
- Results: backend **435/435** tests pass, frontend **256/256** tests pass,
  `next build` passes.
- `tsc --noEmit` still reports **pre-existing** errors in unrelated files
  (backend 103, frontend 6, mostly untyped `res.json()` in old tests). No
  TypeScript error is reported for the new import test or the classification
  data.

## Known limitations

- No production database was available in the sandbox. Reconciliation was done
  against the repository seed (`backend/prisma/seed/oral-questions.json`, 431
  rows), which is the shipped source of truth for the pool. A production DB
  that contains manual questions not present in the seed could still hold a
  near-duplicate; the content-comparing seeder does not remove such rows.
- The duplicate decisions are content reviews, not legal reviews. The imported
  answers are copied verbatim and were not corrected for legal accuracy.
- The workbook itself is not in version control; its SHA-256 above identifies
  the exact source used.
