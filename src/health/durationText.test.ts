import { describe, expect, it } from "vitest";

import { formatDuration } from "./durationText.js";

describe("formatDuration", () => {
  it("shows seconds below one minute", () => {
    expect(formatDuration(0)).toBe("0 s");
    expect(formatDuration(42_000)).toBe("42 s");
    expect(formatDuration(59_999)).toBe("59 s");
  });

  it("shows whole minutes from one minute to below one hour", () => {
    expect(formatDuration(60_000)).toBe("1 min");
    expect(formatDuration(7 * 60_000 + 59_000)).toBe("7 min");
    expect(formatDuration(3_599_999)).toBe("59 min");
  });

  it("shows whole hours without minutes", () => {
    expect(formatDuration(3_600_000)).toBe("1 h");
    expect(formatDuration(3_600_000 + 59_999)).toBe("1 h");
    expect(formatDuration(2 * 3_600_000)).toBe("2 h");
    expect(formatDuration(24 * 3_600_000)).toBe("24 h");
  });

  it("shows hours and minutes from one hour when minutes remain", () => {
    expect(formatDuration(3_600_000 + 60_000)).toBe("1 h 1 min");
    expect(formatDuration(2 * 3_600_000 + 5 * 60_000 + 30_000)).toBe("2 h 5 min");
    expect(formatDuration(26 * 3_600_000 + 59 * 60_000)).toBe("26 h 59 min");
  });
});
