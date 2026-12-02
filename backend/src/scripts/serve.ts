// HTTP server entrypoint. Reads PORT and optionally starts the scheduler.
// Usage: npm run serve
//        npm run serve -- --with-scheduler

import { serve } from "@hono/node-server";
import { createApp } from "../api/app";
import { maybeInitialImport, startScheduler, stopScheduler } from "../scheduler/scheduler";
import { ensureOralPoolSeeded } from "../oral/seed";
import { bootstrapAdmin } from "../auth/service";
import { prisma, disconnectPrisma } from "../db/prisma";

async function main() {
  const port = Number(process.env.PORT ?? 3000);
  const withScheduler = process.argv.includes("--with-scheduler");

  // Bootstrap the oral-exam question pool BEFORE anything else writes to
  // SQLite. In particular, maybeInitialImport() is fire-and-forget and would
  // otherwise race the 604 sequential seed upserts on SQLite's single write
  // lock. A fresh deploy (empty volume) has no rows; an old Phase-10 volume
  // has 9 themes and 377 rows and is repaired transactionally here.
  //
  // A failure is a startup failure on purpose: serving 377 questions while
  // /api/health says "ok" is the misleading state this repair exists to stop.
  // Docker's restart policy can retry the idempotent repair.
  const r = await ensureOralPoolSeeded(prisma());
  if (r.repaired) {
    console.log("Oral theme/scoring migration applied.");
  }
  if (r.seeded) {
    console.log(`Oral question pool seeded: ${r.themes} themes, ${r.questions} questions`);
  }

  if (withScheduler) {
    startScheduler();
    // Bootstrap: populate the DB on a fresh deploy (no prior SUCCESS run) so
    // the API stops returning 503 without waiting up to 6h for the first tick.
    // Non-blocking — the HTTP server starts immediately and data appears once
    // the background import finishes.
    void maybeInitialImport().catch((e) =>
      console.error("Initial import failed:", e),
    );
  }

  // Guarantee the deployment can never be locked out of administration.
  // Creates the "admin" account once (from ADMIN_PASSWORD, else ADMIN_TOKEN),
  // and is a no-op as soon as any admin exists — so a password the operator
  // later changed in the UI is never overwritten on restart.
  try {
    const r = await bootstrapAdmin(prisma());
    if (r.created) {
      console.log(`Bootstrap admin account created: ${r.username}`);
    }
  } catch (e) {
    console.error("Admin bootstrap failed:", e);
  }

  const app = createApp();
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`IHK Prüfungsübersicht API listening on http://localhost:${info.port}`);
  });

  const shutdown = async () => {
    console.log("\nShutting down...");
    stopScheduler();
    await disconnectPrisma();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch(async (e) => {
  console.error("Startup failed:", e);
  await disconnectPrisma();
  process.exit(1);
});
