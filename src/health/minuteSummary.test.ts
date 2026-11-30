import { describe, expect, it } from "vitest";

import { ExchangeOutcomeEnum, SweepResultEnum } from "../shared/oiParser.types.js";
import type { MinuteKlineChange, RequestReport, SampleOutcome } from "../shared/oiParser.types.js";
import { createMinuteSummary } from "./minuteSummary.js";
import type { SummaryContext } from "./minuteSummary.types.js";

const CONTEXT: SummaryContext = {
  symbolCount: 500,
  pendingRowCount: 3,
  activeAddressCount: 2,
  pausedAddressList: ["10.0.0.2"],
};

function createReport(overrides: Partial<RequestReport>): RequestReport {
  return {
    sourceAddress: "10.0.0.1",
    outcome: ExchangeOutcomeEnum.Ok,
    httpStatus: 200,
    usedWeight: null,
    durationMs: 100,
    ...overrides,
  };
}

function createChange(symbol: string): MinuteKlineChange {
  return { symbol, time: 1_795_850_100_000, open: 1, high: 2, low: 1, close: 2, isCreationAllowed: true };
}

function createOutcome(overrides: Partial<SampleOutcome>): SampleOutcome {
  return {
    isNewValue: false,
    isValueChangedWithSameTime: false,
    changeList: [],
    filledMinuteCount: 0,
    pollGapMs: null,
    valueAgeMs: null,
    minuteLatenessMs: null,
    newMinuteValueAgeMs: null,
    ...overrides,
  };
}

describe("createMinuteSummary", () => {
  it("returns zeros and nulls for an empty minute", () => {
    const summary = createMinuteSummary();

    expect(summary.takeSnapshot(CONTEXT)).toEqual({
      request: {
        count: 0,
        countByOutcome: {},
        countByAddress: {},
        maxUsedWeightByAddress: {},
        duration: { medianMs: null, p95Ms: null },
        durationMaxMs: null,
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
        newMinuteValueAge: { medianMs: null, p95Ms: null },
        newMinuteValueCoinCount: 0,
      },
      sweep: {
        completedCount: 0,
        skippedByPauseCount: 0,
        carriedOverCount: 0,
        sweepDuration: { maxMs: null, p95Ms: null },
      },
      write: {
        count: 0,
        failureCount: 0,
        upsertRowCount: 0,
        updateOnlyRowCount: 0,
        durationMaxMs: null,
        durationP95Ms: null,
      },
      context: CONTEXT,
    });
  });

  it("counts requests by outcome and by address", () => {
    const summary = createMinuteSummary();

    summary.recordRequest(createReport({}));
    summary.recordRequest(createReport({}));
    summary.recordRequest(
      createReport({ sourceAddress: "10.0.0.2", outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429 }),
    );

    const { request } = summary.takeSnapshot(CONTEXT);

    expect(request.count).toBe(3);
    expect(request.countByOutcome).toEqual({ ok: 2, rateLimited: 1 });
    expect(request.countByAddress).toEqual({ "10.0.0.1": 2, "10.0.0.2": 1 });
  });

  it("keeps the largest used weight per address and ignores missing weight", () => {
    const summary = createMinuteSummary();

    summary.recordRequest(createReport({ usedWeight: 100 }));
    summary.recordRequest(createReport({ usedWeight: 250 }));
    summary.recordRequest(createReport({ usedWeight: 180 }));
    summary.recordRequest(createReport({ usedWeight: null }));
    summary.recordRequest(createReport({ sourceAddress: "10.0.0.2", usedWeight: null }));

    expect(summary.takeSnapshot(CONTEXT).request.maxUsedWeightByAddress).toEqual({ "10.0.0.1": 250 });
  });

  it("computes the request duration median and 95th percentile", () => {
    const summary = createMinuteSummary();

    for (let i = 1; i <= 100; i += 1) {
      summary.recordRequest(createReport({ durationMs: i }));
    }

    expect(summary.takeSnapshot(CONTEXT).request.duration).toEqual({ medianMs: 50, p95Ms: 95 });
  });

  it("counts new, unchanged and same-time changed values", () => {
    const summary = createMinuteSummary();

    summary.recordSampleOutcome(createOutcome({ isNewValue: true }));
    summary.recordSampleOutcome(createOutcome({ isNewValue: true }));
    summary.recordSampleOutcome(createOutcome({ isNewValue: false }));
    summary.recordSampleOutcome(createOutcome({ isValueChangedWithSameTime: true }));

    const { sample } = summary.takeSnapshot(CONTEXT);

    expect(sample.newValueCount).toBe(2);
    expect(sample.unchangedCount).toBe(2);
    expect(sample.valueChangedWithSameTimeCount).toBe(1);
  });

  it("sums kline changes and filled minutes", () => {
    const summary = createMinuteSummary();

    summary.recordSampleOutcome(
      createOutcome({ changeList: [createChange("A"), createChange("B")], filledMinuteCount: 1 }),
    );
    summary.recordSampleOutcome(createOutcome({ changeList: [createChange("C")], filledMinuteCount: 4 }));

    const { sample } = summary.takeSnapshot(CONTEXT);

    expect(sample.klineChangeCount).toBe(3);
    expect(sample.filledMinuteCount).toBe(5);
  });

  it("computes poll gap, value age and minute lateness statistics and skips nulls", () => {
    const summary = createMinuteSummary();

    for (let i = 1; i <= 100; i += 1) {
      summary.recordSampleOutcome(createOutcome({ pollGapMs: i * 10, valueAgeMs: i, minuteLatenessMs: i * 2 }));
    }

    summary.recordSampleOutcome(createOutcome({}));

    const { sample } = summary.takeSnapshot(CONTEXT);

    expect(sample.maxPollGapMs).toBe(1000);
    expect(sample.pollGapP99Ms).toBe(990);
    expect(sample.valueAge).toEqual({ medianMs: 50, p95Ms: 95 });
    expect(sample.minuteLateness).toEqual({ medianMs: 100, p95Ms: 190 });
  });

  it("counts writes, rows and durations", () => {
    const summary = createMinuteSummary();

    summary.recordWrite({ upsertRowCount: 10, updateOnlyRowCount: 2, durationMs: 40 });
    summary.recordWrite({ upsertRowCount: 5, updateOnlyRowCount: 1, durationMs: 90 });
    summary.recordWriteFailure();
    summary.recordWriteFailure();
    summary.recordWriteFailure();

    expect(summary.takeSnapshot(CONTEXT).write).toEqual({
      count: 2,
      failureCount: 3,
      upsertRowCount: 15,
      updateOnlyRowCount: 3,
      durationMaxMs: 90,
      durationP95Ms: 90,
    });
  });

  it("passes the context through", () => {
    const summary = createMinuteSummary();

    expect(summary.takeSnapshot(CONTEXT).context).toEqual(CONTEXT);
  });

  it("resets everything after a snapshot", () => {
    const summary = createMinuteSummary();

    summary.recordRequest(createReport({ usedWeight: 10, durationMs: 5 }));
    summary.recordSampleOutcome(
      createOutcome({
        isNewValue: true,
        changeList: [createChange("A")],
        filledMinuteCount: 2,
        pollGapMs: 7,
        valueAgeMs: 8,
        minuteLatenessMs: 9,
      }),
    );
    summary.recordWrite({ upsertRowCount: 1, updateOnlyRowCount: 1, durationMs: 3 });
    summary.recordWriteFailure();
    summary.takeSnapshot(CONTEXT);

    const second = summary.takeSnapshot(CONTEXT);

    expect(second.request.count).toBe(0);
    expect(second.request.countByOutcome).toEqual({});
    expect(second.request.maxUsedWeightByAddress).toEqual({});
    expect(second.request.duration.medianMs).toBeNull();
    expect(second.sample.newValueCount).toBe(0);
    expect(second.sample.klineChangeCount).toBe(0);
    expect(second.sample.maxPollGapMs).toBeNull();
    expect(second.sample.valueAge.medianMs).toBeNull();
    expect(second.write.count).toBe(0);
    expect(second.write.failureCount).toBe(0);
    expect(second.write.durationMaxMs).toBeNull();
  });

  it("returns the snapshot of an empty minute after every field was filled and taken", () => {
    const summary = createMinuteSummary();
    const emptySnapshot = createMinuteSummary().takeSnapshot(CONTEXT);

    summary.recordRequest(createReport({ usedWeight: 10, durationMs: 5 }));
    summary.recordRequest(
      createReport({
        sourceAddress: "10.0.0.2",
        outcome: ExchangeOutcomeEnum.Failed,
        httpStatus: null,
        usedWeight: 3,
        durationMs: 9,
      }),
    );
    summary.recordSampleOutcome(
      createOutcome({
        isNewValue: true,
        changeList: [createChange("A")],
        filledMinuteCount: 2,
        pollGapMs: 7,
        valueAgeMs: 8,
        minuteLatenessMs: 9,
      }),
    );
    summary.recordSampleOutcome(createOutcome({ isNewValue: false, isValueChangedWithSameTime: true }));
    summary.recordWrite({ upsertRowCount: 4, updateOnlyRowCount: 5, durationMs: 3 });
    summary.recordWriteFailure();

    const filledSnapshot = summary.takeSnapshot(CONTEXT);

    expect(filledSnapshot).not.toEqual(emptySnapshot);
    expect(filledSnapshot.request.count).toBe(2);
    expect(filledSnapshot.sample.newValueCount).toBe(1);
    expect(filledSnapshot.sample.unchangedCount).toBe(1);
    expect(filledSnapshot.sample.valueChangedWithSameTimeCount).toBe(1);
    expect(filledSnapshot.sample.klineChangeCount).toBe(1);
    expect(filledSnapshot.sample.filledMinuteCount).toBe(2);
    expect(filledSnapshot.sample.maxPollGapMs).toBe(7);
    expect(filledSnapshot.sample.valueAge.medianMs).toBe(8);
    expect(filledSnapshot.sample.minuteLateness.medianMs).toBe(9);
    expect(filledSnapshot.write).toMatchObject({ count: 1, failureCount: 1, upsertRowCount: 4, updateOnlyRowCount: 5 });
    expect(summary.takeSnapshot(CONTEXT)).toEqual(emptySnapshot);
  });

  it("does not share the returned dictionaries with the next minute", () => {
    const summary = createMinuteSummary();

    summary.recordRequest(createReport({}));

    const first = summary.takeSnapshot(CONTEXT);

    summary.recordRequest(createReport({}));
    summary.takeSnapshot(CONTEXT);

    expect(first.request.countByOutcome).toEqual({ ok: 1 });
    expect(first.request.countByAddress).toEqual({ "10.0.0.1": 1 });
  });

  it("computes the median and the 95th percentile of the new minute value age, counts the coins and skips nulls", () => {
    const summary = createMinuteSummary();

    for (let i = 1; i <= 100; i += 1) {
      summary.recordSampleOutcome(createOutcome({ newMinuteValueAgeMs: i * 100 }));
    }

    summary.recordSampleOutcome(createOutcome({}));

    const { sample } = summary.takeSnapshot(CONTEXT);

    expect(sample.newMinuteValueAge).toEqual({ medianMs: 5000, p95Ms: 9500 });
    expect(sample.newMinuteValueCoinCount).toBe(100);

    const emptySample = summary.takeSnapshot(CONTEXT).sample;

    expect(emptySample.newMinuteValueAge).toEqual({ medianMs: null, p95Ms: null });
    expect(emptySample.newMinuteValueCoinCount).toBe(0);
  });

  it("reports the longest request of the minute and resets it with every snapshot", () => {
    const summary = createMinuteSummary();

    summary.recordRequest(createReport({ durationMs: 90 }));
    summary.recordRequest(createReport({ durationMs: 10_000 }));
    summary.recordRequest(createReport({ durationMs: 120 }));

    expect(summary.takeSnapshot(CONTEXT).request.durationMaxMs).toBe(10_000);
    expect(summary.takeSnapshot(CONTEXT).request.durationMaxMs).toBeNull();
  });

  it("counts sweeps by result, sums the carried over coins, summarizes the sweep duration and resets with every snapshot", () => {
    const summary = createMinuteSummary();

    summary.recordSweepResult(SweepResultEnum.Completed);
    summary.recordSweepResult(SweepResultEnum.Completed);
    summary.recordSweepResult(SweepResultEnum.Completed);
    summary.recordSweepResult(SweepResultEnum.SkippedByPause);
    summary.recordSweepCarriedOver(40);
    summary.recordSweepCarriedOver(12);

    for (let i = 1; i <= 100; i += 1) {
      summary.recordSweepDuration(i * 10);
    }

    expect(summary.takeSnapshot(CONTEXT).sweep).toEqual({
      completedCount: 3,
      skippedByPauseCount: 1,
      carriedOverCount: 52,
      sweepDuration: { maxMs: 1000, p95Ms: 950 },
    });
    expect(summary.takeSnapshot(CONTEXT).sweep).toEqual({
      completedCount: 0,
      skippedByPauseCount: 0,
      carriedOverCount: 0,
      sweepDuration: { maxMs: null, p95Ms: null },
    });
  });
});
