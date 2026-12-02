// Manual production repair entrypoint for the oral question pool.
//
// The normal container start performs the same idempotent repair automatically
// (see serve.ts -> ensureOralPoolSeeded). This script exists for the explicit
// production procedure: stop the API, create a verified SQLite backup, then run
// the repair before starting the new image.
//
// It refuses to touch a non-file database and refuses to copy a database with
// a live WAL file. Run it only while the API container is stopped.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { ensureOralPoolSeeded } from "../oral/seed";
import { disconnectPrisma, prisma } from "../db/prisma";

function databasePathFromUrl(url: string): string {
  if (!url.startsWith("file:")) {
    throw new Error("repair-oral-pool only supports SQLite file: DATABASE_URL values");
  }
  const raw = decodeURIComponent(url.slice("file:".length).split("?")[0]);
  return path.resolve(raw);
}

async function assertBackupIntegrity(backupPath: string): Promise<void> {
  const backup = new PrismaClient({
    datasources: { db: { url: `file:${backupPath}` } },
  });
  try {
    const rows = await backup.$queryRawUnsafe<Array<Record<string, unknown>>>(
      "PRAGMA integrity_check",
    );
    const ok =
      rows.length > 0 && Object.values(rows[0]).some((value) => value === "ok");
    if (!ok) {
      throw new Error(
        `backup integrity check failed for ${backupPath}: ${JSON.stringify(rows)}`,
      );
    }
  } finally {
    await backup.$disconnect();
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");

  const dbPath = databasePathFromUrl(databaseUrl);
  if (!fs.existsSync(dbPath)) {
    throw new Error(`database file not found: ${dbPath}`);
  }
  // A -wal file means the API may still be running or was not closed cleanly.
  // Copying only the main file would silently lose committed transactions.
  if (fs.existsSync(`${dbPath}-wal`)) {
    throw new Error(
      `SQLite WAL file exists (${dbPath}-wal); stop the API and checkpoint before repairing`,
    );
  }

  const backupDir = path.join(path.dirname(dbPath), "backups");
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(backupDir, `${path.basename(dbPath)}.${stamp}.backup`);
  fs.copyFileSync(dbPath, backupPath);
  if (fs.statSync(backupPath).size === 0) {
    throw new Error(`backup is empty: ${backupPath}`);
  }
  await assertBackupIntegrity(backupPath);
  console.log(`Backup created and verified: ${backupPath}`);

  // The backup exists before the schema is touched. `db push` is the same
  // schema step as the container entrypoint; the data repair follows in the
  // same process.
  execFileSync("npx", ["prisma", "db", "push", "--accept-data-loss"], {
    cwd: process.cwd(),
    env: process.env,
    stdio: "inherit",
  });

  const result = await ensureOralPoolSeeded(prisma());
  console.log(
    `Oral pool repaired: ${result.themes} themes, ${result.questions} questions, ` +
      `seeded=${result.seeded}, repaired=${result.repaired}`,
  );
  await disconnectPrisma();
  console.log("Restart the API container now.");
}

main().catch(async (error) => {
  console.error("Oral pool repair failed:", error);
  await disconnectPrisma();
  process.exit(1);
});
