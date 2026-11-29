import { describe, expect, it } from "vitest";

import { getMinuteStart, MINUTE_MS } from "./time.js";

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
