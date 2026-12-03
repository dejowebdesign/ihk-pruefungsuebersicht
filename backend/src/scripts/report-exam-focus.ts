// CLI: print the data-quality report for the latest successful import run.
// Usage: DATABASE_URL=file:... npx tsx src/scripts/report-exam-focus.ts
import { prisma, disconnectPrisma } from "../db/prisma";
import { latestSuccessRun } from "../api/helpers";
import { buildExamFocusReport, formatExamFocusReport } from "../lib/exam-focus-report";

async function main() {
  const db = prisma();
  const run = await latestSuccessRun(db);
  if (!run) {
    console.error("Kein erfolgreicher ImportRun vorhanden.");
    process.exitCode = 1;
    return;
  }
  const report = await buildExamFocusReport(db, run.id);
  console.log(formatExamFocusReport(report));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectPrisma();
  });
