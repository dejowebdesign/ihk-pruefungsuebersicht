// Shared countdown helpers for the 15-minute oral-exam timer.
//
// The displayed value is always derived from an absolute expiry timestamp, so
// rerenders and remounts cannot restart it. Boundaries are inclusive:
// 05:00 is yellow, 01:00 is red, 00:00 stays red.

export const ORAL_EXAM_DURATION_SECONDS = 15 * 60;

export type CountdownTone = "neutral" | "warning" | "danger";

export function remainingSeconds(
  expiresAt: string | null | undefined,
  now: number = Date.now(),
): number {
  if (!expiresAt) return 0;
  const end = Date.parse(expiresAt);
  if (!Number.isFinite(end)) return 0;
  return Math.max(0, Math.ceil((end - now) / 1000));
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function countdownTone(totalSeconds: number): CountdownTone {
  if (totalSeconds <= 60) return "danger";
  if (totalSeconds <= 5 * 60) return "warning";
  return "neutral";
}
