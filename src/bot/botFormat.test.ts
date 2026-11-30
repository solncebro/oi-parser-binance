import { describe, expect, it } from "vitest";

import { formatDuration, formatUtcClock, formatUtcDateTime, pluralize } from "./botFormat.js";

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

  it("treats a negative duration as zero", () => {
    expect(formatDuration(-5000)).toBe("0 s");
  });

  it("writes a UTC date and time to the minute", () => {
    expect(formatUtcDateTime(Date.UTC(2026, 10, 29, 12, 0, 59))).toBe("2026-11-29 12:00 UTC");
  });

  it("writes a UTC clock time to the minute", () => {
    expect(formatUtcClock(Date.UTC(2026, 10, 29, 7, 5, 59))).toBe("07:05");
  });

  it("uses the singular for one", () => {
    expect(pluralize(1, "minute")).toBe("1 minute");
    expect(pluralize(0, "minute")).toBe("0 minutes");
    expect(pluralize(38, "minute")).toBe("38 minutes");
  });
});
