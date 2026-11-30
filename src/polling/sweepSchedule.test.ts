import { describe, expect, it } from "vitest";

import { buildSweepSchedule, SweepScheduleError } from "./sweepSchedule.js";
import type { BuildSweepScheduleArgs } from "./sweepSchedule.types.js";

const BASE_ARGS: BuildSweepScheduleArgs = {
  addressCount: 2,
  symbolCount: 517,
  budgetPerAddress: 2100,
  denseWindowStartMs: 1600,
  denseWindowEndMs: 10_000,
  denseSweepSharePercent: 50,
  endGuardMs: 2000,
};

function countOffsetsUpTo(offsetList: number[], limitMs: number): number {
  return offsetList.filter((offsetMs) => offsetMs <= limitMs).length;
}

describe("buildSweepSchedule", () => {
  it.each([1, 2, 3, 4])(
    "builds four sweeps per address for %i addresses with 517 symbols and a budget of 2100, half of them in the dense window",
    (addressCount) => {
      const schedule = buildSweepSchedule({ ...BASE_ARGS, addressCount });
      const offsetList = schedule.sweepList.map((entry) => entry.offsetMs);
      const sweepCount = addressCount * 4;

      expect(schedule.sweepsPerAddress).toBe(4);
      expect(schedule.sweepList).toHaveLength(sweepCount);
      expect(offsetList[0]).toBe(1600);
      expect(offsetList.at(-1)).toBe(58_000);
      expect(countOffsetsUpTo(offsetList, 10_000)).toBe(sweepCount / 2);
      expect(offsetList[sweepCount / 2 - 1]).toBe(10_000);
      expect(offsetList).toEqual([...offsetList].sort((left, right) => left - right));
      expect(new Set(offsetList).size).toBe(offsetList.length);

      for (let addressIndex = 0; addressIndex < addressCount; addressIndex += 1) {
        expect(schedule.sweepList.filter((entry) => entry.addressIndex === addressIndex)).toHaveLength(4);
      }
    },
  );

  it("alternates addresses so that neighbouring sweeps, including the minute wrap, use different addresses", () => {
    for (const addressCount of [2, 3, 4]) {
      const { sweepList } = buildSweepSchedule({ ...BASE_ARGS, addressCount });

      for (let index = 1; index < sweepList.length; index += 1) {
        expect(sweepList[index]?.addressIndex).not.toBe(sweepList[index - 1]?.addressIndex);
      }

      expect(sweepList[0]?.addressIndex).not.toBe(sweepList.at(-1)?.addressIndex);
      expect(sweepList[0]?.addressIndex).toBe(0);
      expect(sweepList[1]?.addressIndex).toBe(1);
      expect(sweepList.at(-1)?.addressIndex).toBe(addressCount - 1);
    }
  });

  it("spreads the dense sweeps evenly over the window and the rest evenly up to the end guard", () => {
    const { sweepList } = buildSweepSchedule({ ...BASE_ARGS, addressCount: 2 });

    expect(sweepList.map((entry) => entry.offsetMs)).toEqual([
      1600, 4400, 7200, 10_000, 22_000, 34_000, 46_000, 58_000,
    ]);
    expect(sweepList.map((entry) => entry.addressIndex)).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
  });

  it("puts every sweep into the window when the share is 100 percent", () => {
    const { sweepList } = buildSweepSchedule({ ...BASE_ARGS, addressCount: 2, denseSweepSharePercent: 100 });

    expect(sweepList.map((entry) => entry.offsetMs)).toEqual([1600, 2800, 4000, 5200, 6400, 7600, 8800, 10_000]);
  });

  it("keeps two sweeps in the window when the share is small and there are at least two sweeps", () => {
    const { sweepList } = buildSweepSchedule({ ...BASE_ARGS, addressCount: 2, denseSweepSharePercent: 1 });

    expect(sweepList.map((entry) => entry.offsetMs)).toEqual([
      1600, 10_000, 18_000, 26_000, 34_000, 42_000, 50_000, 58_000,
    ]);
  });

  it("builds two sweeps at the window edges when there are two", () => {
    const { sweepList, sweepsPerAddress } = buildSweepSchedule({ ...BASE_ARGS, addressCount: 1, symbolCount: 1000 });

    expect(sweepsPerAddress).toBe(2);
    expect(sweepList).toEqual([
      { offsetMs: 1600, addressIndex: 0 },
      { offsetMs: 10_000, addressIndex: 0 },
    ]);
  });

  it("builds one sweep at the window start when there is one", () => {
    const { sweepList, sweepsPerAddress } = buildSweepSchedule({ ...BASE_ARGS, addressCount: 1, symbolCount: 2100 });

    expect(sweepsPerAddress).toBe(1);
    expect(sweepList).toEqual([{ offsetMs: 1600, addressIndex: 0 }]);
  });

  it("puts the third sweep at the end guard when there are three sweeps", () => {
    const { sweepList } = buildSweepSchedule({ ...BASE_ARGS, addressCount: 1, symbolCount: 700 });

    expect(sweepList.map((entry) => entry.offsetMs)).toEqual([1600, 10_000, 58_000]);
  });

  it("keeps requests per address within the budget", () => {
    for (const symbolCount of [1, 30, 517, 1000, 2100]) {
      const { sweepsPerAddress } = buildSweepSchedule({ ...BASE_ARGS, symbolCount });

      expect(sweepsPerAddress * symbolCount).toBeLessThanOrEqual(BASE_ARGS.budgetPerAddress);
    }
  });

  it("throws a clear error when the symbols do not fit into the budget once", () => {
    expect(() => buildSweepSchedule({ ...BASE_ARGS, symbolCount: 2101 })).toThrow(SweepScheduleError);
    expect(() => buildSweepSchedule({ ...BASE_ARGS, symbolCount: 2101 })).toThrow(/2101 symbols do not fit/);
  });

  it.each([
    ["addressCount below one", { addressCount: 0 }],
    ["fractional addressCount", { addressCount: 1.5 }],
    ["symbolCount below one", { symbolCount: 0 }],
    ["budgetPerAddress below one", { budgetPerAddress: 0 }],
    ["negative window start", { denseWindowStartMs: -1 }],
    ["window start equal to window end", { denseWindowStartMs: 10_000 }],
    ["window start after window end", { denseWindowStartMs: 12_000 }],
    ["window end at the end guard", { denseWindowEndMs: 58_000 }],
    ["window end after the end guard", { denseWindowEndMs: 59_000 }],
    ["share below one", { denseSweepSharePercent: 0 }],
    ["share above one hundred", { denseSweepSharePercent: 101 }],
    ["negative end guard", { endGuardMs: -1 }],
  ])("rejects %s", (_name, overrides) => {
    expect(() => buildSweepSchedule({ ...BASE_ARGS, ...overrides })).toThrow(SweepScheduleError);
  });

  it("accepts a zero window start and a zero end guard", () => {
    const { sweepList } = buildSweepSchedule({
      ...BASE_ARGS,
      denseWindowStartMs: 0,
      endGuardMs: 0,
      addressCount: 1,
    });

    expect(sweepList[0]?.offsetMs).toBe(0);
    expect(sweepList.at(-1)?.offsetMs).toBe(60_000);
  });
});
