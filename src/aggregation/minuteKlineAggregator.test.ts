import { describe, expect, it } from "vitest";
import type { MinuteKlineChange, OiSample } from "../shared/oiParser.types.js";
import { createMinuteKlineAggregator } from "./minuteKlineAggregator.js";

const OBSERVATION_GAP_LIMIT_MS = 30_000;
const SYMBOL = "BTCUSDT";

function utc(hours: number, minutes: number, seconds: number): number {
  return Date.UTC(2026, 10, 28, hours, minutes, seconds);
}

function createSample(overrides: Partial<OiSample>): OiSample {
  return {
    symbol: SYMBOL,
    openInterest: 0,
    exchangeTime: 0,
    receivedAt: 0,
    sourceAddress: "127.0.0.1",
    ...overrides,
  };
}

function createKline(time: number, value: number, isCreationAllowed: boolean): MinuteKlineChange {
  return { symbol: SYMBOL, time, open: value, high: value, low: value, close: value, isCreationAllowed };
}

function createAggregator() {
  return createMinuteKlineAggregator({ observationGapLimitMs: OBSERVATION_GAP_LIMIT_MS });
}

describe("createMinuteKlineAggregator", () => {
  it("handles the owner example for point 6", () => {
    const aggregator = createAggregator();

    const first = aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 17, 24), receivedAt: utc(12, 17, 30) }),
    );
    const second = aggregator.applySample(
      createSample({ openInterest: 105, exchangeTime: utc(12, 17, 55), receivedAt: utc(12, 17, 56) }),
    );
    const third = aggregator.applySample(
      createSample({ openInterest: 103, exchangeTime: utc(12, 18, 2), receivedAt: utc(12, 18, 4) }),
    );

    expect(first.isNewValue).toBe(true);
    expect(first.pollGapMs).toBeNull();
    expect(first.filledMinuteCount).toBe(0);
    expect(first.changeList).toEqual([createKline(utc(12, 17, 0), 100, false)]);
    expect(second.changeList).toEqual([
      { symbol: SYMBOL, time: utc(12, 17, 0), open: 100, high: 105, low: 100, close: 105, isCreationAllowed: false },
    ]);
    expect(third.filledMinuteCount).toBe(0);
    expect(third.changeList).toEqual([createKline(utc(12, 18, 0), 103, true)]);
  });

  it("handles the owner example for point 7", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 1000, exchangeTime: utc(12, 4, 50), receivedAt: utc(12, 4, 52) }),
    );

    for (let receivedAt = utc(12, 4, 57); receivedAt < utc(12, 7, 10); receivedAt += 5000) {
      const outcome = aggregator.applySample(
        createSample({ openInterest: 1000, exchangeTime: utc(12, 4, 50), receivedAt }),
      );

      expect(outcome.isNewValue).toBe(false);
      expect(outcome.changeList).toEqual([]);
    }

    const outcome = aggregator.applySample(
      createSample({ openInterest: 1020, exchangeTime: utc(12, 7, 10), receivedAt: utc(12, 7, 12) }),
    );

    expect(outcome.filledMinuteCount).toBe(2);
    expect(outcome.changeList).toEqual([
      createKline(utc(12, 5, 0), 1000, true),
      createKline(utc(12, 6, 0), 1000, true),
      createKline(utc(12, 7, 0), 1020, true),
    ]);
  });

  it("assigns the kline by the exchange time minute and reports lateness", () => {
    const aggregator = createAggregator();

    const outcome = aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 54), receivedAt: utc(12, 1, 0) + 500 }),
    );

    expect(outcome.changeList[0]?.time).toBe(utc(12, 0, 0));
    expect(outcome.minuteLatenessMs).toBe(500);
    expect(outcome.valueAgeMs).toBe(utc(12, 1, 0) + 500 - utc(12, 0, 54));
  });

  it("reports no lateness while the minute has not ended", () => {
    const aggregator = createAggregator();

    const outcome = aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 10), receivedAt: utc(12, 0, 20) }),
    );

    expect(outcome.minuteLatenessMs).toBeNull();
    expect(outcome.valueAgeMs).toBe(10_000);
  });

  it("skips samples whose exchange time is not newer", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 30), receivedAt: utc(12, 0, 31) }),
    );

    const older = aggregator.applySample(
      createSample({ openInterest: 90, exchangeTime: utc(12, 0, 20), receivedAt: utc(12, 0, 36) }),
    );
    const equalSameValue = aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 30), receivedAt: utc(12, 0, 41) }),
    );
    const equalOtherValue = aggregator.applySample(
      createSample({ openInterest: 110, exchangeTime: utc(12, 0, 30), receivedAt: utc(12, 0, 46) }),
    );

    expect(older).toEqual({
      isNewValue: false,
      isValueChangedWithSameTime: false,
      changeList: [],
      filledMinuteCount: 0,
      pollGapMs: 5000,
      valueAgeMs: null,
      minuteLatenessMs: null,
      newMinuteFirstValueDelayMs: null,
    });
    expect(equalSameValue.isNewValue).toBe(false);
    expect(equalSameValue.isValueChangedWithSameTime).toBe(false);
    expect(equalOtherValue.isNewValue).toBe(false);
    expect(equalOtherValue.isValueChangedWithSameTime).toBe(true);
    expect(equalOtherValue.changeList).toEqual([]);
  });

  it("updates high, low and close within a minute and keeps the open", () => {
    const aggregator = createAggregator();
    const time = utc(12, 0, 0);

    const first = aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 10), receivedAt: utc(12, 0, 11) }),
    );
    const second = aggregator.applySample(
      createSample({ openInterest: 120, exchangeTime: utc(12, 0, 20), receivedAt: utc(12, 0, 21) }),
    );
    const third = aggregator.applySample(
      createSample({ openInterest: 90, exchangeTime: utc(12, 0, 30), receivedAt: utc(12, 0, 31) }),
    );
    const fourth = aggregator.applySample(
      createSample({ openInterest: 110, exchangeTime: utc(12, 0, 40), receivedAt: utc(12, 0, 41) }),
    );

    expect(first.changeList).toEqual([createKline(time, 100, false)]);
    expect(second.changeList).toEqual([
      { symbol: SYMBOL, time, open: 100, high: 120, low: 100, close: 120, isCreationAllowed: false },
    ]);
    expect(third.changeList).toEqual([
      { symbol: SYMBOL, time, open: 100, high: 120, low: 90, close: 90, isCreationAllowed: false },
    ]);
    expect(fourth.changeList).toEqual([
      { symbol: SYMBOL, time, open: 100, high: 120, low: 90, close: 110, isCreationAllowed: false },
    ]);
  });

  it("treats a poll gap of exactly the limit as continuous observation", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 50), receivedAt: utc(12, 0, 50) }),
    );

    const outcome = aggregator.applySample(
      createSample({ openInterest: 110, exchangeTime: utc(12, 1, 15), receivedAt: utc(12, 1, 20) }),
    );

    expect(outcome.pollGapMs).toBe(30_000);
    expect(outcome.changeList).toEqual([createKline(utc(12, 1, 0), 110, true)]);
  });

  it("treats a poll gap above the limit as interrupted observation", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 50), receivedAt: utc(12, 0, 50) }),
    );

    const outcome = aggregator.applySample(
      createSample({ openInterest: 110, exchangeTime: utc(12, 3, 15), receivedAt: utc(12, 1, 20) + 1 }),
    );

    expect(outcome.pollGapMs).toBe(30_001);
    expect(outcome.filledMinuteCount).toBe(0);
    expect(outcome.changeList).toEqual([createKline(utc(12, 3, 0), 110, false)]);
  });

  it("keeps the interruption across polls that returned the previous exchange time", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 50), receivedAt: utc(12, 0, 50) }),
    );
    aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 50), receivedAt: utc(12, 3, 30) }),
    );

    const outcome = aggregator.applySample(
      createSample({ openInterest: 110, exchangeTime: utc(12, 3, 33), receivedAt: utc(12, 3, 35) }),
    );

    expect(outcome.pollGapMs).toBe(5000);
    expect(outcome.filledMinuteCount).toBe(0);
    expect(outcome.changeList).toEqual([createKline(utc(12, 3, 0), 110, false)]);
  });

  it("gives the creation right again at the next transition after an interrupted one", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 50), receivedAt: utc(12, 0, 50) }),
    );

    const interrupted = aggregator.applySample(
      createSample({ openInterest: 110, exchangeTime: utc(12, 1, 35), receivedAt: utc(12, 1, 36) }),
    );
    const resumed = aggregator.applySample(
      createSample({ openInterest: 120, exchangeTime: utc(12, 2, 5), receivedAt: utc(12, 2, 6) }),
    );

    expect(interrupted.changeList).toEqual([createKline(utc(12, 1, 0), 110, false)]);
    expect(resumed.changeList).toEqual([createKline(utc(12, 2, 0), 120, true)]);
  });

  it("denies creation for the minute observed from the middle and allows it for the next", () => {
    const aggregator = createAggregator();

    const first = aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 17, 24), receivedAt: utc(12, 17, 30) }),
    );
    const second = aggregator.applySample(
      createSample({ openInterest: 101, exchangeTime: utc(12, 17, 40), receivedAt: utc(12, 17, 41) }),
    );
    const third = aggregator.applySample(
      createSample({ openInterest: 102, exchangeTime: utc(12, 17, 50), receivedAt: utc(12, 17, 51) }),
    );
    const fourth = aggregator.applySample(
      createSample({ openInterest: 103, exchangeTime: utc(12, 18, 5), receivedAt: utc(12, 18, 6) }),
    );

    expect(first.changeList[0]?.isCreationAllowed).toBe(false);
    expect(second.changeList[0]?.isCreationAllowed).toBe(false);
    expect(third.changeList[0]?.isCreationAllowed).toBe(false);
    expect(fourth.changeList[0]?.isCreationAllowed).toBe(true);
  });

  it("does not change already returned changes after later samples", () => {
    const aggregator = createAggregator();

    const first = aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 10), receivedAt: utc(12, 0, 11) }),
    );
    const snapshot = structuredClone(first.changeList);

    aggregator.applySample(
      createSample({ openInterest: 150, exchangeTime: utc(12, 0, 20), receivedAt: utc(12, 0, 21) }),
    );
    const third = aggregator.applySample(
      createSample({ openInterest: 80, exchangeTime: utc(12, 1, 5), receivedAt: utc(12, 1, 6) }),
    );
    const thirdSnapshot = structuredClone(third.changeList);

    aggregator.applySample(
      createSample({ openInterest: 200, exchangeTime: utc(12, 1, 15), receivedAt: utc(12, 1, 16) }),
    );

    expect(first.changeList).toEqual(snapshot);
    expect(third.changeList).toEqual(thirdSnapshot);
  });

  it("keeps symbols independent and forgets a symbol on request", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ symbol: "AAAUSDT", openInterest: 100, exchangeTime: utc(12, 0, 10), receivedAt: utc(12, 0, 11) }),
    );
    const other = aggregator.applySample(
      createSample({ symbol: "BBBUSDT", openInterest: 500, exchangeTime: utc(12, 0, 5), receivedAt: utc(12, 0, 12) }),
    );
    const sameTimeOtherSymbol = aggregator.applySample(
      createSample({ symbol: "AAAUSDT", openInterest: 100, exchangeTime: utc(12, 0, 10), receivedAt: utc(12, 0, 16) }),
    );

    expect(other.isNewValue).toBe(true);
    expect(other.pollGapMs).toBeNull();
    expect(other.changeList).toEqual([{ ...createKline(utc(12, 0, 0), 500, false), symbol: "BBBUSDT" }]);
    expect(sameTimeOtherSymbol.isNewValue).toBe(false);

    aggregator.forgetSymbol("AAAUSDT");

    const afterForget = aggregator.applySample(
      createSample({ symbol: "AAAUSDT", openInterest: 100, exchangeTime: utc(12, 0, 10), receivedAt: utc(12, 0, 20) }),
    );

    expect(afterForget.isNewValue).toBe(true);
    expect(afterForget.pollGapMs).toBeNull();
    expect(afterForget.changeList).toEqual([{ ...createKline(utc(12, 0, 0), 100, false), symbol: "AAAUSDT" }]);
  });

  it("reports zero poll gap when receivedAt goes backwards and never decreases the last poll time", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 10), receivedAt: utc(12, 0, 30) }),
    );

    const backwards = aggregator.applySample(
      createSample({ openInterest: 110, exchangeTime: utc(12, 0, 15), receivedAt: utc(12, 0, 20) }),
    );
    const next = aggregator.applySample(
      createSample({ openInterest: 120, exchangeTime: utc(12, 1, 0), receivedAt: utc(12, 1, 0) }),
    );

    expect(backwards.pollGapMs).toBe(0);
    expect(next.pollGapMs).toBe(30_000);
    expect(next.changeList).toEqual([createKline(utc(12, 1, 0), 120, true)]);
  });

  it("fills every missed minute after a long silence with continuous polling", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 700, exchangeTime: utc(12, 0, 10), receivedAt: utc(12, 0, 10) }),
    );

    for (let receivedAt = utc(12, 0, 40); receivedAt < utc(14, 30, 5); receivedAt += 30_000) {
      aggregator.applySample(createSample({ openInterest: 700, exchangeTime: utc(12, 0, 10), receivedAt }));
    }

    const outcome = aggregator.applySample(
      createSample({ openInterest: 800, exchangeTime: utc(14, 30, 5), receivedAt: utc(14, 30, 5) }),
    );

    expect(outcome.filledMinuteCount).toBe(149);
    expect(outcome.changeList).toHaveLength(150);
    expect(outcome.changeList[0]).toEqual(createKline(utc(12, 1, 0), 700, true));
    expect(outcome.changeList[148]).toEqual(createKline(utc(14, 29, 0), 700, true));
    expect(outcome.changeList[149]).toEqual(createKline(utc(14, 30, 0), 800, true));
    expect(outcome.changeList.slice(0, 149).every((change) => change.close === 700)).toBe(true);
  });

  it("clears the interruption after an accepted sample in the same minute", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 0, 10), receivedAt: utc(12, 0, 10) }),
    );

    const interruptedSameMinute = aggregator.applySample(
      createSample({ openInterest: 110, exchangeTime: utc(12, 0, 20), receivedAt: utc(12, 1, 0) }),
    );
    const transition = aggregator.applySample(
      createSample({ openInterest: 120, exchangeTime: utc(12, 1, 5), receivedAt: utc(12, 1, 6) }),
    );

    expect(interruptedSameMinute.pollGapMs).toBe(50_000);
    expect(interruptedSameMinute.changeList).toEqual([
      { symbol: SYMBOL, time: utc(12, 0, 0), open: 100, high: 110, low: 100, close: 110, isCreationAllowed: false },
    ]);
    expect(transition.changeList).toEqual([createKline(utc(12, 1, 0), 120, true)]);
  });

  it("assigns the last millisecond of a minute to that minute and the next millisecond to the next", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(11, 59, 50), receivedAt: utc(11, 59, 50) }),
    );

    const minuteStart = aggregator.applySample(
      createSample({ openInterest: 110, exchangeTime: utc(12, 0, 20), receivedAt: utc(12, 0, 20) }),
    );
    const lastMillisecond = aggregator.applySample(
      createSample({ openInterest: 120, exchangeTime: utc(12, 0, 59) + 999, receivedAt: utc(12, 1, 0) + 100 }),
    );
    const nextMinute = aggregator.applySample(
      createSample({ openInterest: 130, exchangeTime: utc(12, 1, 0), receivedAt: utc(12, 1, 0) + 200 }),
    );

    expect(minuteStart.changeList).toEqual([createKline(utc(12, 0, 0), 110, true)]);
    expect(lastMillisecond.changeList).toEqual([
      { symbol: SYMBOL, time: utc(12, 0, 0), open: 110, high: 120, low: 110, close: 120, isCreationAllowed: true },
    ]);
    expect(nextMinute.filledMinuteCount).toBe(0);
    expect(nextMinute.changeList).toEqual([createKline(utc(12, 1, 0), 130, true)]);
  });

  it("starts the next day kline without filling rows across midnight", () => {
    const aggregator = createAggregator();

    aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(23, 59, 50), receivedAt: utc(23, 59, 50) }),
    );

    const outcome = aggregator.applySample(
      createSample({
        openInterest: 110,
        exchangeTime: Date.UTC(2026, 10, 29, 0, 0, 5),
        receivedAt: Date.UTC(2026, 10, 29, 0, 0, 10),
      }),
    );

    expect(outcome.filledMinuteCount).toBe(0);
    expect(outcome.changeList).toEqual([createKline(Date.UTC(2026, 10, 29, 0, 0, 0), 110, true)]);
  });

  it("reports the delay of the first accepted value of a new minute from the start of that minute", () => {
    const aggregator = createAggregator();

    const firstEver = aggregator.applySample(
      createSample({ openInterest: 100, exchangeTime: utc(12, 17, 50), receivedAt: utc(12, 17, 51) }),
    );
    const sameMinute = aggregator.applySample(
      createSample({ openInterest: 101, exchangeTime: utc(12, 17, 58), receivedAt: utc(12, 17, 59) }),
    );
    const newMinute = aggregator.applySample(
      createSample({ openInterest: 102, exchangeTime: utc(12, 18, 5), receivedAt: utc(12, 18, 7) }),
    );
    const secondInNewMinute = aggregator.applySample(
      createSample({ openInterest: 103, exchangeTime: utc(12, 18, 20), receivedAt: utc(12, 18, 21) }),
    );
    const notNewer = aggregator.applySample(
      createSample({ openInterest: 104, exchangeTime: utc(12, 18, 20), receivedAt: utc(12, 18, 25) }),
    );
    const afterGap = aggregator.applySample(
      createSample({ openInterest: 105, exchangeTime: utc(12, 21, 3), receivedAt: utc(12, 21, 9) }),
    );

    expect(firstEver.newMinuteFirstValueDelayMs).toBeNull();
    expect(sameMinute.newMinuteFirstValueDelayMs).toBeNull();
    expect(newMinute.newMinuteFirstValueDelayMs).toBe(7000);
    expect(secondInNewMinute.newMinuteFirstValueDelayMs).toBeNull();
    expect(notNewer.newMinuteFirstValueDelayMs).toBeNull();
    expect(afterGap.newMinuteFirstValueDelayMs).toBe(9000);
  });
});
