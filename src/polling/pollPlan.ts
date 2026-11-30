import { PollModeEnum } from "../shared/oiParser.types.js";
import type { DescribePollPlanArgs, PollPlan } from "./pollPlan.types.js";
import { buildSweepSchedule } from "./sweepSchedule.js";

const MS_PER_SECOND = 1000;
const FIRST_ADDRESS_LETTER_CODE = "A".charCodeAt(0);
const LETTER_COUNT = 26;

function formatSeconds(valueMs: number): string {
  return (valueMs / MS_PER_SECOND).toFixed(1);
}

function formatAddressLetter(addressIndex: number): string {
  return addressIndex < LETTER_COUNT
    ? String.fromCharCode(FIRST_ADDRESS_LETTER_CODE + addressIndex)
    : `#${String(addressIndex + 1)}`;
}

function describePollPlan(args: DescribePollPlanArgs): PollPlan {
  const basePlan: PollPlan = {
    pollMode: args.pollMode,
    addressCount: args.addressCount,
    symbolCount: args.symbolCount,
    weightBudgetPerAddress: args.weightBudgetPerAddress,
    sweepsPerAddress: null,
    denseWindow: null,
    endGuardMs: null,
    sweepMomentList: [],
    unavailableDetail: null,
  };

  if (args.pollMode !== PollModeEnum.Sweep) {
    return basePlan;
  }

  const sweepPlan: PollPlan = {
    ...basePlan,
    denseWindow: {
      startMs: args.denseWindowStartMs,
      endMs: args.denseWindowEndMs,
      sharePercent: args.denseSweepSharePercent,
    },
    endGuardMs: args.sweepEndGuardMs,
  };

  if (args.symbolCount < 1 || args.addressCount < 1) {
    return sweepPlan;
  }

  try {
    const schedule = buildSweepSchedule({
      addressCount: args.addressCount,
      symbolCount: args.symbolCount,
      budgetPerAddress: args.weightBudgetPerAddress,
      denseWindowStartMs: args.denseWindowStartMs,
      denseWindowEndMs: args.denseWindowEndMs,
      denseSweepSharePercent: args.denseSweepSharePercent,
      endGuardMs: args.sweepEndGuardMs,
    });

    return {
      ...sweepPlan,
      sweepsPerAddress: schedule.sweepsPerAddress,
      sweepMomentList: schedule.sweepList.map(
        (entry) => `${formatSeconds(entry.offsetMs)}${formatAddressLetter(entry.addressIndex)}`,
      ),
    };
  } catch (error) {
    return { ...sweepPlan, unavailableDetail: error instanceof Error ? error.message : String(error) };
  }
}

function formatPollPlanText(plan: PollPlan): string {
  if (plan.pollMode !== PollModeEnum.Sweep || plan.denseWindow === null || plan.endGuardMs === null) {
    return `poll mode ${plan.pollMode}, budget ${String(plan.weightBudgetPerAddress)} requests per address per minute`;
  }

  const windowText = `dense window ${formatSeconds(plan.denseWindow.startMs)}-${formatSeconds(plan.denseWindow.endMs)} s with ${String(plan.denseWindow.sharePercent)}% of sweeps, end guard ${formatSeconds(plan.endGuardMs)} s`;
  const baseText = `poll mode ${plan.pollMode}, address count ${String(plan.addressCount)}`;

  if (plan.unavailableDetail !== null) {
    return `${baseText}, ${windowText}, sweep schedule unavailable: ${plan.unavailableDetail}`;
  }

  if (plan.sweepsPerAddress === null) {
    return `${baseText}, ${windowText}, sweep schedule not built yet`;
  }

  return `${baseText}, sweeps per address ${String(plan.sweepsPerAddress)}, ${windowText}, sweep moments ${plan.sweepMomentList.join(" ")}`;
}

export { describePollPlan, formatPollPlanText };
