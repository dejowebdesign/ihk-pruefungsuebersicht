// Default examiner name for a new oral exam.
//
// The identity is always the server-resolved session (or the legacy ADMIN_TOKEN
// mapped to admin), never a client-supplied user id. The admin account gets the
// customer's fixed default; an examiner is shown the account name. A blank
// account name falls back to a neutral label instead of inventing a person.

import type { Role } from "../auth/service";

export const ADMIN_DEFAULT_EXAMINER_NAME = "Dejan Popovic";
export const FALLBACK_EXAMINER_NAME = "Prüfer/in";

export interface ExaminerIdentity {
  role: Role;
  username: string;
}

/** `null` when there is no authenticated identity. */
export function defaultExaminerName(
  identity: ExaminerIdentity | null | undefined,
): string | null {
  if (!identity) return null;
  if (identity.role === "admin") return ADMIN_DEFAULT_EXAMINER_NAME;
  const username = typeof identity.username === "string" ? identity.username.trim() : "";
  return username || FALLBACK_EXAMINER_NAME;
}
