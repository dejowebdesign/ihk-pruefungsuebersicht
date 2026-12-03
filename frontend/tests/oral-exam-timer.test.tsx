// The 15-minute oral-exam countdown: absolute time, exact colour boundaries,
// no reset on rerender/remount, one interval per instance and independent
// instances.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { ExamCountdown } from "@/components/ExamCountdown";
import {
  countdownTone,
  formatCountdown,
  remainingSeconds,
} from "@/lib/countdown";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");

function at(seconds: number): string {
  return new Date(NOW + seconds * 1000).toISOString();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("countdown helpers", () => {
  it("formats MM:SS and applies the exact colour boundaries", () => {
    expect(formatCountdown(900)).toBe("15:00");
    expect(formatCountdown(301)).toBe("05:01");
    expect(formatCountdown(300)).toBe("05:00");
    expect(formatCountdown(61)).toBe("01:01");
    expect(formatCountdown(60)).toBe("01:00");
    expect(formatCountdown(0)).toBe("00:00");

    expect(countdownTone(900)).toBe("neutral");
    expect(countdownTone(301)).toBe("neutral");
    expect(countdownTone(300)).toBe("warning");
    expect(countdownTone(61)).toBe("warning");
    expect(countdownTone(60)).toBe("danger");
    expect(countdownTone(0)).toBe("danger");
  });

  it("clamps expired timestamps to zero", () => {
    expect(remainingSeconds(at(-5))).toBe(0);
    expect(remainingSeconds("not-a-date")).toBe(0);
    expect(remainingSeconds(null)).toBe(0);
  });
});

describe("ExamCountdown", () => {
  it("starts at 15:00 and ticks down once per second", () => {
    render(<ExamCountdown expiresAt={at(900)} />);

    const timer = screen.getByRole("timer");
    expect(timer).toHaveTextContent("15:00");
    expect(timer).toHaveClass("oral-timer--neutral");

    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("timer")).toHaveTextContent("14:59");
  });

  it("turns yellow at exactly 05:00 and red at exactly 01:00", () => {
    const { rerender } = render(<ExamCountdown expiresAt={at(300)} />);
    expect(screen.getByRole("timer")).toHaveTextContent("05:00");
    expect(screen.getByRole("timer")).toHaveClass("oral-timer--warning");

    rerender(<ExamCountdown expiresAt={at(60)} />);
    expect(screen.getByRole("timer")).toHaveTextContent("01:00");
    expect(screen.getByRole("timer")).toHaveClass("oral-timer--danger");
  });

  it("stops at 00:00 and stays red", () => {
    render(<ExamCountdown expiresAt={at(1)} />);

    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("timer")).toHaveTextContent("00:00");
    expect(screen.getByRole("timer")).toHaveClass("oral-timer--danger");

    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("timer")).toHaveTextContent("00:00");
    expect(screen.getByRole("timer")).toHaveClass("oral-timer--danger");
  });

  it("does not reset on a rerender and keeps one interval", () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const { rerender } = render(<ExamCountdown expiresAt={at(900)} />);

    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("timer")).toHaveTextContent("14:55");

    rerender(<ExamCountdown expiresAt={at(900)} />);
    expect(screen.getByRole("timer")).toHaveTextContent("14:55");
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
  });

  it("does not restart after a remount with the same expiry", () => {
    const { unmount } = render(<ExamCountdown expiresAt={at(900)} />);
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByRole("timer")).toHaveTextContent("14:50");
    unmount();

    render(<ExamCountdown expiresAt={at(900)} />);
    expect(screen.getByRole("timer")).toHaveTextContent("14:50");
  });

  it("gives two instances independent timers", () => {
    render(
      <>
        <ExamCountdown expiresAt={at(900)} />
        <ExamCountdown expiresAt={at(600)} />
      </>,
    );

    const [first, second] = screen.getAllByRole("timer");
    expect(first).toHaveTextContent("15:00");
    expect(second).toHaveTextContent("10:00");

    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getAllByRole("timer")[0]).toHaveTextContent("14:59");
    expect(screen.getAllByRole("timer")[1]).toHaveTextContent("09:59");
  });

  it("cleans its interval up on unmount", () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const { unmount } = render(<ExamCountdown expiresAt={at(900)} />);
    unmount();
    expect(clearSpy).toHaveBeenCalled();
  });

  it("renders nothing without an expiry", () => {
    render(<ExamCountdown expiresAt={null} />);
    expect(screen.queryByRole("timer")).toBeNull();
  });
});
