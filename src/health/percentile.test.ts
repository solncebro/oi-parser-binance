import { describe, expect, it } from "vitest";

import { computePercentile } from "./percentile.js";

describe("computePercentile", () => {
  it("returns null for an empty list", () => {
    expect(computePercentile([], 50)).toBeNull();
  });

  it("returns the only element for any percent", () => {
    expect(computePercentile([7], 1)).toBe(7);
    expect(computePercentile([7], 50)).toBe(7);
    expect(computePercentile([7], 99)).toBe(7);
  });

  it("returns the lower middle element for an even count", () => {
    expect(computePercentile([4, 1, 3, 2], 50)).toBe(2);
  });

  it("returns the middle element for an odd count", () => {
    expect(computePercentile([5, 1, 3, 2, 4], 50)).toBe(3);
  });

  it("returns the 95th and 99th percentiles by nearest rank", () => {
    const valueList = Array.from({ length: 100 }, (_, index) => 100 - index);

    expect(computePercentile(valueList, 95)).toBe(95);
    expect(computePercentile(valueList, 99)).toBe(99);
  });

  it("rounds the rank up", () => {
    expect(computePercentile([10, 20, 30], 95)).toBe(30);
    expect(computePercentile([10, 20, 30], 1)).toBe(10);
  });

  it("does not change the source list", () => {
    const valueList = [3, 1, 2];

    computePercentile(valueList, 50);

    expect(valueList).toEqual([3, 1, 2]);
  });
});
