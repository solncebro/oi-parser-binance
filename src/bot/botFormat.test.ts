import { describe, expect, it } from "vitest";

import { formatDuration, formatUtcDateTime, formatUtcDayClock, pluralize } from "./botFormat.js";

describe("bot format", () => {
  it("writes durations below a minute in whole seconds", () => {
    expect(formatDuration(0)).toBe("0 s");
    expect(formatDuration(13_900)).toBe("13 s");
    expect(formatDuration(59_999)).toBe("59 s");
  });

  it("writes durations from a minute to an hour as minutes and seconds, dropping zero seconds", () => {
    expect(formatDuration(60_000)).toBe("1 min");
    expect(formatDuration(193_000)).toBe("3 min 13 s");
  });

  it("writes durations from an hour as hours and minutes, dropping zero minutes", () => {
    expect(formatDuration(6 * 3_600_000)).toBe("6 h");
    expect(formatDuration(3 * 3_600_000 + 42 * 60_000 + 40_000)).toBe("3 h 42 min");
  });

  it("writes durations from a day as days and hours, dropping zero hours", () => {
    expect(formatDuration(24 * 3_600_000)).toBe("1 d");
    expect(formatDuration(29 * 3_600_000 + 59 * 60_000)).toBe("1 d 5 h");
    expect(formatDuration(48 * 3_600_000)).toBe("2 d");
    expect(formatDuration(3 * 86_400_000 + 7 * 3_600_000 + 5 * 60_000)).toBe("3 d 7 h");
  });

  it("keeps the hours format just below a day", () => {
    expect(formatDuration(24 * 3_600_000 - 1)).toBe("23 h 59 min");
  });

  it("treats a negative duration as zero", () => {
    expect(formatDuration(-5000)).toBe("0 s");
  });

  it("writes a UTC date and time to the minute", () => {
    expect(formatUtcDateTime(Date.UTC(2026, 10, 29, 12, 0, 59))).toBe("2026-11-29 12:00 UTC");
  });

  it("writes a UTC month, day and clock time", () => {
    expect(formatUtcDayClock(Date.UTC(2026, 11, 1, 15, 20, 59))).toBe("12-01 15:20");
    expect(formatUtcDayClock(Date.UTC(2026, 0, 9, 0, 5))).toBe("01-09 00:05");
  });

  it("uses the singular for one", () => {
    expect(pluralize(1, "minute")).toBe("1 minute");
    expect(pluralize(0, "minute")).toBe("0 minutes");
    expect(pluralize(38, "minute")).toBe("38 minutes");
  });
});
