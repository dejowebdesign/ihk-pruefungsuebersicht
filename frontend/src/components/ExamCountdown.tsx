"use client";
import { useEffect, useState } from "react";
import {
  countdownTone,
  formatCountdown,
  remainingSeconds,
} from "@/lib/countdown";

interface ExamCountdownProps {
  expiresAt: string | null | undefined;
  label?: string;
}

/**
 * Small absolute-time countdown. One interval per mounted instance; it is
 * cleared on unmount and as soon as 00:00 is reached.
 */
export function ExamCountdown({
  expiresAt,
  label = "Verbleibende Prüfungszeit",
}: ExamCountdownProps) {
  const [remaining, setRemaining] = useState(() => remainingSeconds(expiresAt));

  useEffect(() => {
    if (!expiresAt) return;

    let interval: ReturnType<typeof setInterval> | null = null;
    const update = () => {
      const next = remainingSeconds(expiresAt);
      setRemaining(next);
      if (next <= 0 && interval !== null) {
        clearInterval(interval);
        interval = null;
      }
    };

    update();
    if (remainingSeconds(expiresAt) > 0) {
      interval = setInterval(update, 1000);
    }
    return () => {
      if (interval !== null) clearInterval(interval);
    };
  }, [expiresAt]);

  if (!expiresAt) return null;

  const time = formatCountdown(remaining);
  return (
    <span
      className={`oral-timer oral-timer--${countdownTone(remaining)}`}
      role="timer"
      aria-label={`${label}: ${time}`}
      title={label}
    >
      <ClockIcon />
      {time}
    </span>
  );
}

function ClockIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}
