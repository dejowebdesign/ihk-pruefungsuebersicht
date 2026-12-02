// Deduplicate existing CaseExample rows by content.
//
// Scope is one import run at a time. Every run is a snapshot of the source and
// older runs are kept for change detection/history, so rows from different runs
// are never compared with or deleted against each other.
//
// The plan is pure and testable; the apply step writes a JSON backup before it
// deletes anything.

import fs from "node:fs/promises";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import {
  caseExampleFingerprint,
  type CaseExampleContent,
} from "../lib/case-example-fingerprint";

export interface CaseExampleRow extends CaseExampleContent {
  id: string;
  importRunId: string;
  sourceRowNumber: number;
}

export interface CaseExampleDuplicateGroup<T extends CaseExampleRow = CaseExampleRow> {
  fingerprint: string;
  importRunId: string;
  keep: T;
  duplicates: T[];
}

export interface CaseExampleDedupePlan<T extends CaseExampleRow = CaseExampleRow> {
  before: number;
  after: number;
  duplicateCount: number;
  groups: CaseExampleDuplicateGroup<T>[];
  duplicateRows: T[];
}

/**
 * Group rows by (importRunId, content fingerprint) and mark every copy except
 * the first source row as a duplicate. Rows with different content are never
 * grouped, even when their titles are similar.
 */
export function planCaseExampleDedupe<T extends CaseExampleRow>(
  rows: T[],
): CaseExampleDedupePlan<T> {
  const groups = new Map<string, { fingerprint: string; importRunId: string; rows: T[] }>();

  for (const row of rows) {
    const fingerprint = caseExampleFingerprint(row);
    const key = `${row.importRunId}\u0000${fingerprint}`;
    const group = groups.get(key) ?? {
      fingerprint,
      importRunId: row.importRunId,
      rows: [],
    };
    group.rows.push(row);
    groups.set(key, group);
  }

  const duplicateGroups: CaseExampleDuplicateGroup<T>[] = [];
  const duplicateRows: T[] = [];

  for (const group of groups.values()) {
    if (group.rows.length <= 1) continue;
    const ordered = [...group.rows].sort(
      (a, b) => a.sourceRowNumber - b.sourceRowNumber || a.id.localeCompare(b.id),
    );
    const [keep, ...duplicates] = ordered;
    duplicateGroups.push({
      fingerprint: group.fingerprint,
      importRunId: group.importRunId,
      keep,
      duplicates,
    });
    duplicateRows.push(...duplicates);
  }

  return {
    before: rows.length,
    after: rows.length - duplicateRows.length,
    duplicateCount: duplicateRows.length,
    groups: duplicateGroups,
    duplicateRows,
  };
}

export interface CaseExampleDedupeOptions {
  /** Restrict the cleanup to one import run (default: all runs). */
  importRunId?: string;
  /** Without this flag the plan is only reported, nothing is deleted. */
  apply?: boolean;
  /** Defaults to `backups/` next to the SQLite database. */
  backupPath?: string;
}

export interface CaseExampleDedupeResult extends CaseExampleDedupePlan {
  deletedCount: number;
  backupPath?: string;
}

function defaultBackupPath(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const url = process.env.DATABASE_URL ?? "";
  const filePath = url.startsWith("file:")
    ? url.slice("file:".length).split("?")[0]
    : "";
  const baseDir = filePath
    ? path.dirname(path.resolve(process.cwd(), filePath))
    : path.resolve(process.cwd(), "data");
  return path.join(baseDir, "backups", `case-example-dedupe-${stamp}.json`);
}

/**
 * Read the stored case examples, plan the cleanup and (with `apply`) write a
 * backup then delete the duplicate rows. The kept row is never modified.
 */
export async function dedupeCaseExamples(
  db: PrismaClient,
  options: CaseExampleDedupeOptions = {},
): Promise<CaseExampleDedupeResult> {
  const rows = await db.caseExample.findMany({
    where: options.importRunId ? { importRunId: options.importRunId } : undefined,
    orderBy: [{ importRunId: "asc" }, { sourceRowNumber: "asc" }],
  });
  const plan = planCaseExampleDedupe(rows);

  if (!options.apply || plan.duplicateCount === 0) {
    return { ...plan, deletedCount: 0 };
  }

  const backupPath = options.backupPath ?? defaultBackupPath();
  await fs.mkdir(path.dirname(backupPath), { recursive: true });
  await fs.writeFile(
    backupPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        importRunId: options.importRunId ?? null,
        before: plan.before,
        after: plan.after,
        duplicateCount: plan.duplicateCount,
        groups: plan.groups.map((g) => ({
          importRunId: g.importRunId,
          fingerprint: g.fingerprint,
          keepId: g.keep.id,
          keepSourceRowNumber: g.keep.sourceRowNumber,
          duplicateIds: g.duplicates.map((d) => d.id),
          duplicateSourceRowNumbers: g.duplicates.map((d) => d.sourceRowNumber),
        })),
        kept: plan.groups.map((g) => g.keep),
        deleted: plan.duplicateRows,
        allRows: rows,
      },
      null,
      2,
    ),
    "utf8",
  );

  const deleted = await db.$transaction(async (tx) => {
    const idsByRun = new Map<string, string[]>();
    for (const row of plan.duplicateRows) {
      const ids = idsByRun.get(row.importRunId) ?? [];
      ids.push(row.id);
      idsByRun.set(row.importRunId, ids);
    }

    let deletedCount = 0;
    for (const [importRunId, ids] of idsByRun) {
      const result = await tx.caseExample.deleteMany({ where: { id: { in: ids } } });
      deletedCount += result.count;

      // Keep the run counters consistent with the rows that remain. dataRecords
      // is reduced by the rows actually removed, caseExamples is recounted.
      const run = await tx.importRun.findUnique({
        where: { id: importRunId },
        select: { dataRecords: true },
      });
      if (!run) continue;
      const remaining = await tx.caseExample.count({ where: { importRunId } });
      await tx.importRun.update({
        where: { id: importRunId },
        data: {
          caseExamples: remaining,
          dataRecords: Math.max(0, run.dataRecords - result.count),
        },
      });
    }
    return deletedCount;
  });

  return { ...plan, deletedCount: deleted, backupPath };
}
