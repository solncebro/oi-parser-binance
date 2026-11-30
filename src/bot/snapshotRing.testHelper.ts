import type { MinuteSummarySnapshot } from "../health/minuteSummary.types.js";
import type { CreateSnapshotArgs } from "./snapshotRing.testHelper.types.js";

function createSnapshot(args: CreateSnapshotArgs): MinuteSummarySnapshot {
  return {
    request: {
      count: args.count ?? 0,
      countByOutcome: args.countByOutcome ?? {},
      countByAddress: args.countByAddress ?? {},
      maxUsedWeightByAddress: args.maxUsedWeightByAddress ?? {},
      duration: { medianMs: null, p95Ms: null },
    },
    sample: {
      newValueCount: 0,
      unchangedCount: 0,
      valueChangedWithSameTimeCount: 0,
      klineChangeCount: 0,
      filledMinuteCount: 0,
      maxPollGapMs: null,
      pollGapP99Ms: null,
      valueAge: { medianMs: null, p95Ms: null },
      minuteLateness: { medianMs: null, p95Ms: null },
      newMinuteFirstValueDelay: { medianMs: null, p95Ms: null },
    },
    sweep: { completedCount: 0, skippedByPauseCount: 0, skippedByUnfinishedCount: 0 },
    write: {
      count: 0,
      failureCount: args.failureCount ?? 0,
      upsertRowCount: 0,
      updateOnlyRowCount: 0,
      durationMaxMs: null,
      durationP95Ms: null,
    },
    context: {
      symbolCount: 0,
      pendingRowCount: 0,
      activeAddressCount: 0,
      pausedAddressList: args.pausedAddressList ?? [],
    },
  };
}

export { createSnapshot };
