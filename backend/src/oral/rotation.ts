// Legacy rotation state (Phase 11) — READ ONLY since Phase 19.
//
// Phase 11 rotated the theme of a 13th extra question and persisted a counter
// in `OralRotationState` so it survived restarts. The 15-question model has a
// fixed distribution and no extra question, so new exams no longer advance or
// read the rotation. The table and this read helper are kept so historical
// databases stay intact and the counter can be inspected for diagnostics.
//
// Nothing in the exam-creation path calls this module any more.

import type { PrismaClient } from "@prisma/client";

/** Fixed id of the single rotation-state row. */
export const ROTATION_STATE_ID = "oral-rotation";

type Db = PrismaClient;
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

/** Read the current counter without advancing it (diagnostics/tests). */
export async function readRotation(db: Db | Tx): Promise<number> {
  const client = db as Tx;
  const state = await client.oralRotationState.findUnique({ where: { id: ROTATION_STATE_ID } });
  return state?.counter ?? 0;
}
