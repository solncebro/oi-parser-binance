import { describe, expect, it } from "vitest";

import { formatUtcTimestamp, getMinuteStart, MINUTE_MS } from "./time.js";

describe("getMinuteStart", () => {
  it("returns 0 for 0", () => {
    expect(getMinuteStart(0)).toBe(0);
  });

  it("keeps an exact minute boundary", () => {
    expect(getMinuteStart(3 * MINUTE_MS)).toBe(3 * MINUTE_MS);
  });

  it("rounds the middle of a minute down", () => {
    expect(getMinuteStart(3 * MINUTE_MS + 30_000)).toBe(3 * MINUTE_MS);
  });

  it("rounds the last millisecond of a minute down", () => {
    expect(getMinuteStart(4 * MINUTE_MS - 1)).toBe(3 * MINUTE_MS);
  });

  it("works for a real timestamp", () => {
    expect(getMinuteStart(1_764_337_265_123)).toBe(1_764_337_260_000);
  });

  it("exports the minute length", () => {
    expect(MINUTE_MS).toBe(60_000);
  });
});

describe("formatUtcTimestamp", () => {
  it("formats a real timestamp as UTC text without milliseconds", () => {
    expect(formatUtcTimestamp(1_796_250_878_010)).toBe("2026-12-02 22:34:38 UTC");
  });

  it("formats the epoch start", () => {
    expect(formatUtcTimestamp(0)).toBe("1970-01-01 00:00:00 UTC");
  });

  it("returns the unknown time text for a number that is not a date", () => {
    expect(formatUtcTimestamp(Number.NaN)).toBe("unknown time");
    expect(formatUtcTimestamp(Number.POSITIVE_INFINITY)).toBe("unknown time");
  });
});
