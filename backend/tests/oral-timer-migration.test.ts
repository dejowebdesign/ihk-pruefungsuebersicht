// The timer migration is additive: existing OralExam rows keep every field and
// receive NULL startedAt/expiresAt, which the read API treats as a historical
// in-progress row (stable fallback from createdAt).

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MIGRATION = path.resolve(
  __dirname,
  "../prisma/migrations/20261204000000_oral_exam_timer/migration.sql",
);

describe("oral exam timer migration", () => {
  it("adds both columns without changing an existing exam", () => {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (p: string) => {
        exec(sql: string): void;
        prepare(sql: string): { get(): unknown; all(): unknown[] };
        close(): void;
      };
    };
    const dbPath = path.join(os.tmpdir(), `ihk-oral-timer-migration-${Date.now()}.db`);
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE "OralExam" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "candidateId" TEXT NOT NULL,
          "status" TEXT NOT NULL DEFAULT 'draft',
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" DATETIME NOT NULL,
          "completedAt" DATETIME
        );
        INSERT INTO "OralExam"
          ("id","candidateId","status","createdAt","updatedAt","completedAt")
        VALUES
          ('e1','c1','in_progress','2026-01-01T00:00:00.000Z',
           '2026-01-02T00:00:00.000Z',NULL);
      `);

      db.exec(fs.readFileSync(MIGRATION, "utf8"));

      const columns = db.prepare(`PRAGMA table_info("OralExam")`).all() as Array<{
        name: string;
      }>;
      expect(columns.map((c) => c.name)).toContain("startedAt");
      expect(columns.map((c) => c.name)).toContain("expiresAt");

      const row = db
        .prepare(
          `SELECT "id","candidateId","status","createdAt","updatedAt","completedAt","startedAt","expiresAt"
           FROM "OralExam" WHERE "id" = 'e1'`,
        )
        .get() as Record<string, unknown>;
      expect(row).toEqual({
        id: "e1",
        candidateId: "c1",
        status: "in_progress",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
        completedAt: null,
        startedAt: null,
        expiresAt: null,
      });
    } finally {
      db.close();
      if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    }
  });
});
