// CLI: remove exact duplicate CaseExample rows from the current database.
//
// Default is a dry run. Use --apply to write a JSON backup and delete the
// duplicates. Scope can be restricted to one import run with --run <id>.
//
// Usage:
//   npx tsx src/scripts/dedupe-case-examples.ts
//   npx tsx src/scripts/dedupe-case-examples.ts --apply
//   npx tsx src/scripts/dedupe-case-examples.ts --apply --run <importRunId>
//   npx tsx src/scripts/dedupe-case-examples.ts --apply --backup /path/backup.json

import { prisma, disconnectPrisma } from "../db/prisma";
import { dedupeCaseExamples } from "../importer/case-example-dedupe";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const importRunId = option("--run");
  const backupPath = option("--backup");

  const result = await dedupeCaseExamples(prisma(), {
    apply,
    importRunId,
    backupPath,
  });

  console.log(`Mode:            ${apply ? "APPLY" : "DRY RUN"}`);
  console.log(`Import run:      ${importRunId ?? "all runs"}`);
  console.log(`Rows before:     ${result.before}`);
  console.log(`Duplicate rows:  ${result.duplicateCount}`);
  console.log(`Rows after:      ${result.after}`);
  console.log(`Duplicate groups: ${result.groups.length}`);
  if (result.groups.length > 0) {
    console.log("\nGroups (keep -> duplicates):");
    for (const group of result.groups) {
      console.log(
        `  ${group.importRunId} row ${group.keep.sourceRowNumber} -> ${group.duplicates
          .map((d) => d.sourceRowNumber)
          .join(", ")}  ${(group.keep.scenario ?? "").slice(0, 70)}`,
      );
    }
  }
  if (apply) {
    console.log(`\nDeleted rows:    ${result.deletedCount}`);
    if (result.backupPath) {
      console.log(`Backup written:  ${result.backupPath}`);
    }
  } else if (result.duplicateCount > 0) {
    console.log("\nNo changes written. Re-run with --apply to delete the duplicates.");
  }

  await disconnectPrisma();
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : error);
  await disconnectPrisma();
  process.exitCode = 1;
});
