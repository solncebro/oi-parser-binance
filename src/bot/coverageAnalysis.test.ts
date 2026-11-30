import { describe, expect, it } from "vitest";

import { analyzeCoverage, analyzeLag, computeCoverageWindow, GAP_WINDOW_MINUTE_COUNT } from "./coverageAnalysis.js";

function utc(day: number, hour: number, minute = 0): number {
  return Date.UTC(2026, 10, day, hour, minute);
}

describe("coverage window", () => {
  it("spans the last whole hour before the current minute when the application started long ago", () => {
    expect(computeCoverageWindow({ serverTimeMs: utc(29, 12, 31) + 20000, startedAtMs: utc(20, 0) })).toEqual({
      startMs: utc(29, 11, 31),
      endMs: utc(29, 12, 31),
      lastMinuteStartMs: utc(29, 12, 30),
      expectedMinuteCount: 60,
    });
    expect(GAP_WINDOW_MINUTE_COUNT).toBe(60);
  });

  it("starts at the application start rounded up to the minute when the start is inside the hour", () => {
    expect(computeCoverageWindow({ serverTimeMs: utc(29, 12, 0) + 5000, startedAtMs: utc(29, 11, 20) + 1000 })).toEqual(
      {
        startMs: utc(29, 11, 21),
        endMs: utc(29, 12, 0),
        lastMinuteStartMs: utc(29, 11, 59),
        expectedMinuteCount: 39,
      },
    );
  });

  it("does not round a start that is exactly on a minute", () => {
    expect(computeCoverageWindow({ serverTimeMs: utc(29, 12, 0) + 5000, startedAtMs: utc(29, 11, 30) })).toMatchObject({
      startMs: utc(29, 11, 30),
      expectedMinuteCount: 30,
    });
  });

  it("never expects a negative number of minutes", () => {
    expect(
      computeCoverageWindow({ serverTimeMs: utc(29, 12, 0) + 30000, startedAtMs: utc(29, 12, 0) + 10000 }),
    ).toMatchObject({
      expectedMinuteCount: 0,
    });
  });
});

describe("coverage", () => {
  it("has no gaps when every coin has the expected number of minutes: 60 of 60", () => {
    expect(
      analyzeCoverage({
        minuteCountBySymbol: { AAAUSDT: 60, BBBUSDT: 60 },
        lastMinuteSymbolCount: 2,
        symbolCount: 2,
        expectedMinuteCount: 60,
      }),
    ).toEqual({
      symbolCount: 2,
      lastMinuteSymbolCount: 2,
      gapSymbolCount: 0,
      unknownSymbolCount: 0,
      totalMissingMinuteCount: 0,
      gapList: [],
    });
  });

  it("counts a coin with fewer minutes as a gap, keeps its present minutes and sums the missing ones", () => {
    const analysis = analyzeCoverage({
      minuteCountBySymbol: { AAAUSDT: 60, BBBUSDT: 55, CCCUSDT: 58 },
      lastMinuteSymbolCount: 3,
      symbolCount: 3,
      expectedMinuteCount: 60,
    });

    expect(analysis.gapSymbolCount).toBe(2);
    expect(analysis.totalMissingMinuteCount).toBe(7);
    expect(analysis.gapList).toEqual([
      { symbol: "BBBUSDT", presentMinuteCount: 55, missingMinuteCount: 5 },
      { symbol: "CCCUSDT", presentMinuteCount: 58, missingMinuteCount: 2 },
    ]);
  });

  it("orders gaps by the number of missing minutes, then by name", () => {
    const analysis = analyzeCoverage({
      minuteCountBySymbol: { ZZZUSDT: 58, BBBUSDT: 58, AAAUSDT: 59, CCCUSDT: 55 },
      lastMinuteSymbolCount: 4,
      symbolCount: 4,
      expectedMinuteCount: 60,
    });

    expect(analysis.gapList.map((gap) => gap.symbol)).toEqual(["CCCUSDT", "BBBUSDT", "ZZZUSDT", "AAAUSDT"]);
  });

  it("counts a coin of the list without any row as a gap of the whole window", () => {
    const analysis = analyzeCoverage({
      minuteCountBySymbol: { AAAUSDT: 60 },
      lastMinuteSymbolCount: 1,
      symbolCount: 3,
      expectedMinuteCount: 60,
    });

    expect(analysis.unknownSymbolCount).toBe(2);
    expect(analysis.gapSymbolCount).toBe(2);
    expect(analysis.totalMissingMinuteCount).toBe(120);
    expect(analysis.gapList).toEqual([]);
  });

  it("does not report an excess of minutes as a negative gap", () => {
    const analysis = analyzeCoverage({
      minuteCountBySymbol: { AAAUSDT: 61 },
      lastMinuteSymbolCount: 1,
      symbolCount: 1,
      expectedMinuteCount: 60,
    });

    expect(analysis.totalMissingMinuteCount).toBe(0);
    expect(analysis.gapSymbolCount).toBe(0);
  });

  it("passes the number of coins with a row in the last full minute through", () => {
    expect(
      analyzeCoverage({
        minuteCountBySymbol: {},
        lastMinuteSymbolCount: 519,
        symbolCount: 522,
        expectedMinuteCount: 0,
      }).lastMinuteSymbolCount,
    ).toBe(519);
  });
});

describe("lag", () => {
  const SERVER_TIME = utc(29, 12, 0) + 30000;

  it("returns null when no coin has a recent row", () => {
    expect(analyzeLag({ lastTimeBySymbol: {}, serverTimeMs: SERVER_TIME })).toBeNull();
  });

  it("takes the median, the maximum and the list ordered from the largest lag", () => {
    const analysis = analyzeLag({
      lastTimeBySymbol: {
        AAAUSDT: SERVER_TIME - 10_000,
        BBBUSDT: SERVER_TIME - 13_000,
        CCCUSDT: SERVER_TIME - 193_000,
      },
      serverTimeMs: SERVER_TIME,
    });

    expect(analysis).toEqual({
      symbolCount: 3,
      medianLagMs: 13_000,
      maxLagMs: 193_000,
      behindSymbolCount: 0,
      lagList: [
        { symbol: "CCCUSDT", lagMs: 193_000 },
        { symbol: "BBBUSDT", lagMs: 13_000 },
        { symbol: "AAAUSDT", lagMs: 10_000 },
      ],
    });
  });

  it("averages the two middle values for an even number of coins", () => {
    const analysis = analyzeLag({
      lastTimeBySymbol: { AAAUSDT: SERVER_TIME - 10_000, BBBUSDT: SERVER_TIME - 20_000 },
      serverTimeMs: SERVER_TIME,
    });

    expect(analysis?.medianLagMs).toBe(15_000);
  });

  it("treats a row stamped after the server time as no lag", () => {
    const analysis = analyzeLag({ lastTimeBySymbol: { AAAUSDT: SERVER_TIME + 5000 }, serverTimeMs: SERVER_TIME });

    expect(analysis).toMatchObject({ symbolCount: 1, medianLagMs: 0, maxLagMs: 0 });
  });

  it("counts only coins behind by more than five minutes, not exactly five", () => {
    const analysis = analyzeLag({
      lastTimeBySymbol: {
        AAAUSDT: SERVER_TIME - 300_000,
        BBBUSDT: SERVER_TIME - 300_001,
        CCCUSDT: SERVER_TIME - 900_000,
      },
      serverTimeMs: SERVER_TIME,
    });

    expect(analysis?.behindSymbolCount).toBe(2);
  });

  it("orders equal lags by name", () => {
    const analysis = analyzeLag({
      lastTimeBySymbol: { ZZZUSDT: SERVER_TIME - 5000, AAAUSDT: SERVER_TIME - 5000 },
      serverTimeMs: SERVER_TIME,
    });

    expect(analysis?.lagList.map((entry) => entry.symbol)).toEqual(["AAAUSDT", "ZZZUSDT"]);
  });
});
