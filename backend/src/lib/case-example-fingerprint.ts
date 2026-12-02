// Content fingerprint for case examples.
//
// The source sheet contains the same case several times with a different
// masterId. We must only treat rows as duplicates when their actual content is
// identical. Formatting-only differences (extra spaces, CRLF vs LF, Unicode
// composition) are ignored; wording, answers and solutions are not.
//
// IDs, row numbers and import metadata are deliberately excluded: they differ
// between duplicate copies and are not part of the case content.

export const CASE_EXAMPLE_CONTENT_FIELDS = [
  "category",
  "scenario",
  "perfectAnswer",
  "legalBasis",
  "difficulty",
  "cluster",
  "followUp1",
  "answer1",
  "followUp2",
  "answer2",
] as const;

export type CaseExampleContent = {
  [K in (typeof CASE_EXAMPLE_CONTENT_FIELDS)[number]]: string | null;
};

/**
 * Normalize a value for COMPARISON ONLY. Stored text is never rewritten.
 * - Unicode NFC so composed/decomposed umlauts compare equal.
 * - All whitespace runs (spaces, tabs, CR/LF, NBSP) become one space.
 */
export function normalizeCaseText(value: string | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value).normalize("NFC").replace(/\s+/g, " ").trim();
}

/** Stable content-only key. Two rows with the same key are exact duplicates. */
export function caseExampleFingerprint(c: CaseExampleContent): string {
  return JSON.stringify(CASE_EXAMPLE_CONTENT_FIELDS.map((field) => normalizeCaseText(c[field])));
}
