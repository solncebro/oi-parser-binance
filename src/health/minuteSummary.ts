import { computePercentile } from "./percentile.js";
import { SweepResultEnum } from "../shared/oiParser.types.js";
import type { KlineWriteResult, RequestReport, SampleOutcome } from "../shared/oiParser.types.js";
import type { DurationSummary, MinuteSummary, MinuteSummarySnapshot, SummaryContext } from "./minuteSummary.types.js";

const MEDIAN_PERCENT = 50;
const P95_PERCENT = 95;
const P99_PERCENT = 99;

function summarizeDuration(valueList: number[]): DurationSummary {
  return {
    medianMs: computePercentile(valueList, MEDIAN_PERCENT),
    p95Ms: computePercentile(valueList, P95_PERCENT),
  };
}

function findMax(valueList: number[]): number | null {
  if (valueList.length === 0) {
    return null;
  }

  return valueList.reduce((acc, value) => Math.max(acc, value));
}

function createMinuteSummary(): MinuteSummary {
  let requestCount = 0;
  let countByOutcome: Record<string, number> = {};
  let countByAddress: Record<string, number> = {};
  let maxUsedWeightByAddress: Record<string, number> = {};
  let requestDurationList: number[] = [];

  let newValueCount = 0;
  let unchangedCount = 0;
  let valueChangedWithSameTimeCount = 0;
  let klineChangeCount = 0;
  let filledMinuteCount = 0;
  let pollGapList: number[] = [];
  let valueAgeList: number[] = [];
  let minuteLatenessList: number[] = [];
  let newMinuteValueAgeList: number[] = [];

  let completedSweepCount = 0;
  let skippedByPauseSweepCount = 0;
  let carriedOverSweepCount = 0;
  let sweepDurationList: number[] = [];

  let writeCount = 0;
  let writeFailureCount = 0;
  let upsertRowCount = 0;
  let updateOnlyRowCount = 0;
  let writeDurationList: number[] = [];

  function recordRequest(report: RequestReport): void {
    requestCount += 1;
    countByOutcome[report.outcome] = (countByOutcome[report.outcome] ?? 0) + 1;
    countByAddress[report.sourceAddress] = (countByAddress[report.sourceAddress] ?? 0) + 1;
    requestDurationList.push(report.durationMs);

    if (report.usedWeight !== null) {
      maxUsedWeightByAddress[report.sourceAddress] = Math.max(
        maxUsedWeightByAddress[report.sourceAddress] ?? report.usedWeight,
        report.usedWeight,
      );
    }
  }

  function recordSampleOutcome(outcome: SampleOutcome): void {
    if (outcome.isNewValue) {
      newValueCount += 1;
    } else {
      unchangedCount += 1;
    }

    if (outcome.isValueChangedWithSameTime) {
      valueChangedWithSameTimeCount += 1;
    }

    klineChangeCount += outcome.changeList.length;
    filledMinuteCount += outcome.filledMinuteCount;

    if (outcome.pollGapMs !== null) {
      pollGapList.push(outcome.pollGapMs);
    }

    if (outcome.valueAgeMs !== null) {
      valueAgeList.push(outcome.valueAgeMs);
    }

    if (outcome.minuteLatenessMs !== null) {
      minuteLatenessList.push(outcome.minuteLatenessMs);
    }

    if (outcome.newMinuteValueAgeMs !== null) {
      newMinuteValueAgeList.push(outcome.newMinuteValueAgeMs);
    }
  }

  function recordSweepResult(result: SweepResultEnum): void {
    switch (result) {
      case SweepResultEnum.Completed:
        completedSweepCount += 1;

        return;
      case SweepResultEnum.SkippedByPause:
        skippedByPauseSweepCount += 1;
    }
  }

  function recordSweepCarriedOver(count: number): void {
    carriedOverSweepCount += count;
  }

  function recordSweepDuration(durationMs: number): void {
    sweepDurationList.push(durationMs);
  }

  function recordWrite(result: KlineWriteResult): void {
    writeCount += 1;
    upsertRowCount += result.upsertRowCount;
    updateOnlyRowCount += result.updateOnlyRowCount;
    writeDurationList.push(result.durationMs);
  }

  function recordWriteFailure(): void {
    writeFailureCount += 1;
  }

  function resetAll(): void {
    requestCount = 0;
    countByOutcome = {};
    countByAddress = {};
    maxUsedWeightByAddress = {};
    requestDurationList = [];
    newValueCount = 0;
    unchangedCount = 0;
    valueChangedWithSameTimeCount = 0;
    klineChangeCount = 0;
    filledMinuteCount = 0;
    pollGapList = [];
    valueAgeList = [];
    minuteLatenessList = [];
    newMinuteValueAgeList = [];
    completedSweepCount = 0;
    skippedByPauseSweepCount = 0;
    carriedOverSweepCount = 0;
    sweepDurationList = [];
    writeCount = 0;
    writeFailureCount = 0;
    upsertRowCount = 0;
    updateOnlyRowCount = 0;
    writeDurationList = [];
  }

  function takeSnapshot(context: SummaryContext): MinuteSummarySnapshot {
    const snapshot: MinuteSummarySnapshot = {
      request: {
        count: requestCount,
        countByOutcome,
        countByAddress,
        maxUsedWeightByAddress,
        duration: summarizeDuration(requestDurationList),
        durationMaxMs: findMax(requestDurationList),
      },
      sample: {
        newValueCount,
        unchangedCount,
        valueChangedWithSameTimeCount,
        klineChangeCount,
        filledMinuteCount,
        maxPollGapMs: findMax(pollGapList),
        pollGapP99Ms: computePercentile(pollGapList, P99_PERCENT),
        valueAge: summarizeDuration(valueAgeList),
        minuteLateness: summarizeDuration(minuteLatenessList),
        newMinuteValueAge: summarizeDuration(newMinuteValueAgeList),
        newMinuteValueCoinCount: newMinuteValueAgeList.length,
      },
      sweep: {
        completedCount: completedSweepCount,
        skippedByPauseCount: skippedByPauseSweepCount,
        carriedOverCount: carriedOverSweepCount,
        sweepDuration: { maxMs: findMax(sweepDurationList), p95Ms: computePercentile(sweepDurationList, P95_PERCENT) },
      },
      write: {
        count: writeCount,
        failureCount: writeFailureCount,
        upsertRowCount,
        updateOnlyRowCount,
        durationMaxMs: findMax(writeDurationList),
        durationP95Ms: computePercentile(writeDurationList, P95_PERCENT),
      },
      context,
    };

    resetAll();

    return snapshot;
  }

  return {
    recordRequest,
    recordSampleOutcome,
    recordWrite,
    recordWriteFailure,
    recordSweepResult,
    recordSweepCarriedOver,
    recordSweepDuration,
    takeSnapshot,
  };
}

export { createMinuteSummary };
