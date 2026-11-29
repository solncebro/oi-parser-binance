import { describe, expect, it } from "vitest";

import { readDiskFreePercent } from "./diskSpace.js";

describe("readDiskFreePercent", () => {
  it("returns a percent between 0 and 100 for the root directory", async () => {
    const percent = await readDiskFreePercent("/");

    expect(percent).toBeGreaterThanOrEqual(0);
    expect(percent).toBeLessThanOrEqual(100);
  });

  it("rejects for a missing directory", async () => {
    await expect(readDiskFreePercent("/definitely/missing/directory")).rejects.toThrow();
  });
});
