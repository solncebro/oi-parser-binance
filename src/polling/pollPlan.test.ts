import { describe, expect, it } from "vitest";

import { PollModeEnum } from "../shared/oiParser.types.js";
import { describePollPlan, formatPollPlanText } from "./pollPlan.js";
import type { DescribePollPlanArgs } from "./pollPlan.types.js";

const DEFAULT_ARGS: DescribePollPlanArgs = {
  pollMode: PollModeEnum.Sweep,
  addressCount: 4,
  symbolCount: 522,
  weightBudgetPerAddress: 2100,
  denseWindowStartMs: 1600,
  denseWindowEndMs: 10_000,
  denseSweepSharePercent: 50,
  sweepEndGuardMs: 2000,
};

describe("describePollPlan", () => {
  it("lists the sweep moments of four addresses and 522 symbols with the letter of the address", () => {
    const plan = describePollPlan(DEFAULT_ARGS);

    expect(plan.sweepsPerAddress).toBe(4);
    expect(plan.sweepMomentList).toEqual([
      "1.6A",
      "2.8B",
      "4.0C",
      "5.2D",
      "6.4A",
      "7.6B",
      "8.8C",
      "10.0D",
      "16.0A",
      "22.0B",
      "28.0C",
      "34.0D",
      "40.0A",
      "46.0B",
      "52.0C",
      "58.0D",
    ]);
    expect(plan.denseWindow).toEqual({ startMs: 1600, endMs: 10_000, sharePercent: 50 });
    expect(plan.endGuardMs).toBe(2000);
    expect(plan.unavailableDetail).toBeNull();
  });

  it("reports only the mode and the budget in round mode", () => {
    const plan = describePollPlan({ ...DEFAULT_ARGS, pollMode: PollModeEnum.Round });

    expect(plan).toMatchObject({
      pollMode: "round",
      sweepsPerAddress: null,
      denseWindow: null,
      endGuardMs: null,
      sweepMomentList: [],
    });
    expect(formatPollPlanText(plan)).toBe("poll mode round, budget 2100 requests per address per minute");
  });

  it("builds no schedule while the symbol list is not loaded", () => {
    const plan = describePollPlan({ ...DEFAULT_ARGS, symbolCount: 0 });

    expect(plan.sweepsPerAddress).toBeNull();
    expect(plan.sweepMomentList).toEqual([]);
    expect(plan.denseWindow).not.toBeNull();
    expect(formatPollPlanText(plan)).toContain("sweep schedule not built yet");
  });

  it("reports why the schedule is unavailable when the symbols do not fit into the budget", () => {
    const plan = describePollPlan({ ...DEFAULT_ARGS, symbolCount: 3000 });

    expect(plan.sweepsPerAddress).toBeNull();
    expect(plan.unavailableDetail).toContain("do not fit");
    expect(formatPollPlanText(plan)).toContain("sweep schedule unavailable");
  });

  it("formats the sweep text with the window, the guard and the moments", () => {
    expect(formatPollPlanText(describePollPlan({ ...DEFAULT_ARGS, addressCount: 2 }))).toBe(
      "poll mode sweep, address count 2, sweeps per address 4, dense window 1.6-10.0 s with 50% of sweeps, end guard 2.0 s, sweep moments 1.6A 4.4B 7.2A 10.0B 22.0A 34.0B 46.0A 58.0B",
    );
  });
});
