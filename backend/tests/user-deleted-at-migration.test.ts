// The deletedAt migration is additive: an existing User row must survive with
// every original field unchanged and the new column NULL.

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MIGRATION = path.resolve(
  __dirname,
  "../prisma/migrations/20261203000000_user_deleted_at/migration.sql",
);

describe("user deletedAt migration", () => {
  it("adds the column without changing an existing user", () => {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
      DatabaseSync: new (p: string) => {
        exec(sql: string): void;
        prepare(sql: string): { get(): unknown; all(): unknown[] };
        close(): void;
      };
    };
    const dbPath = path.join(os.tmpdir(), `ihk-user-deleted-at-${Date.now()}.db`);
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE "User" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "username" TEXT NOT NULL,
          "passwordHash" TEXT NOT NULL,
          "role" TEXT NOT NULL DEFAULT 'examiner',
          "active" BOOLEAN NOT NULL DEFAULT true,
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" DATETIME NOT NULL,
          "disabledAt" DATETIME
        );
        CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
        INSERT INTO "User"
          ("id","username","passwordHash","role","active","createdAt","updatedAt","disabledAt")
        VALUES
          ('u1','admin','scrypt$HASH','admin',1,'2026-01-01T00:00:00.000Z',
           '2026-01-02T00:00:00.000Z',NULL);
      `);

      db.exec(fs.readFileSync(MIGRATION, "utf8"));

      const columns = db.prepare(`PRAGMA table_info("User")`).all() as Array<{
        name: string;
      }>;
      expect(columns.map((c) => c.name)).toContain("deletedAt");

      const row = db
        .prepare(
          `SELECT "id","username","passwordHash","role","active","createdAt","updatedAt","disabledAt","deletedAt"
           FROM "User" WHERE "id" = 'u1'`,
        )
        .get() as Record<string, unknown>;
      expect(row).toEqual({
        id: "u1",
        username: "admin",
        passwordHash: "scrypt$HASH",
        role: "admin",
        active: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
        disabledAt: null,
        deletedAt: null,
      });
    } finally {
      db.close();
      if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    }
  });
});
