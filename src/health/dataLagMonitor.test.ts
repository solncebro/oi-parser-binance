import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDataLagMonitor, evaluateDataLag } from "./dataLagMonitor.js";
import type { DataLagMonitor, LatestRowTime } from "./dataLagMonitor.types.js";
import type { DataLagHarness } from "./dataLagMonitor.testHelper.types.js";
import { createMemoryLogger } from "./memoryLogger.testHelper.js";

const SERVER_NOW_MS = 1_795_850_000_000;
const WARN_LEVEL = 40;
const ERROR_LEVEL = 50;

function createRowList(symbolList: string[], lagMs: number): LatestRowTime[] {
  return symbolList.map((symbol) => ({ symbol, lastTimeMs: SERVER_NOW_MS - lagMs }));
}

function createSymbolList(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_value, index) => `${prefix}${String(index).padStart(4, "0")}USDT`);
}

describe("evaluateDataLag", () => {
  it("is not a problem when every coin is fresh", () => {
    const symbolList = createSymbolList(10, "A");
    const verdict = evaluateDataLag({
      latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList: createRowList(symbolList, 30_000) },
      symbolList,
    });

    expect(verdict.isProblem).toBe(false);
    expect(verdict.medianLagMs).toBe(30_000);
    expect(verdict.laggardCount).toBe(0);
  });

  it("measures the lag of a coin from the server time to the time of its last row", () => {
    const verdict = evaluateDataLag({
      latestRowTimes: {
        serverNowMs: SERVER_NOW_MS,
        rowList: [{ symbol: "AAAUSDT", lastTimeMs: SERVER_NOW_MS - 45_000 }],
      },
      symbolList: ["AAAUSDT"],
    });

    expect(verdict.worstList).toEqual([{ symbol: "AAAUSDT", lagMs: 45_000 }]);
  });

  it("counts a row ahead of the server time as lag zero", () => {
    const verdict = evaluateDataLag({
      latestRowTimes: {
        serverNowMs: SERVER_NOW_MS,
        rowList: [{ symbol: "AAAUSDT", lastTimeMs: SERVER_NOW_MS + 5000 }],
      },
      symbolList: ["AAAUSDT"],
    });

    expect(verdict.medianLagMs).toBe(0);
  });

  it("is a problem when the median lag is above two minutes, and not at exactly two minutes", () => {
    const symbolList = createSymbolList(5, "A");
    const above = evaluateDataLag({
      latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList: createRowList(symbolList, 120_001) },
      symbolList,
    });
    const exact = evaluateDataLag({
      latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList: createRowList(symbolList, 120_000) },
      symbolList,
    });

    expect(above.isProblem).toBe(true);
    expect(above.medianLagMs).toBe(120_001);
    expect(exact.isProblem).toBe(false);
  });

  it("takes the middle of the two middle lags for an even number of coins", () => {
    const verdict = evaluateDataLag({
      latestRowTimes: {
        serverNowMs: SERVER_NOW_MS,
        rowList: [
          { symbol: "AAAUSDT", lastTimeMs: SERVER_NOW_MS - 10_000 },
          { symbol: "BBBUSDT", lastTimeMs: SERVER_NOW_MS - 50_000 },
        ],
      },
      symbolList: ["AAAUSDT", "BBBUSDT"],
    });

    expect(verdict.medianLagMs).toBe(30_000);
  });

  it("is a problem when more coins than 2 percent of the list lag behind more than 5 minutes", () => {
    const freshSymbolList = createSymbolList(980, "F");
    const freshList = createRowList(freshSymbolList, 30_000);
    const twentyBehind = createRowList(createSymbolList(20, "L"), 400_000);
    const twentyOneBehind = createRowList(createSymbolList(21, "L"), 400_000);
    const atLimit = evaluateDataLag({
      latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList: [...freshList, ...twentyBehind] },
      symbolList: [...freshSymbolList, ...createSymbolList(20, "L")],
    });
    const overLimit = evaluateDataLag({
      latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList: [...freshList.slice(1), ...twentyOneBehind] },
      symbolList: [...freshSymbolList.slice(1), ...createSymbolList(21, "L")],
    });

    expect(atLimit.laggardCount).toBe(20);
    expect(atLimit.isProblem).toBe(false);
    expect(overLimit.laggardCount).toBe(21);
    expect(overLimit.isProblem).toBe(true);
  });

  it("allows three laggards in a short list and reports four", () => {
    const freshSymbolList = createSymbolList(96, "F");
    const freshList = createRowList(freshSymbolList, 30_000);
    const atLimit = evaluateDataLag({
      latestRowTimes: {
        serverNowMs: SERVER_NOW_MS,
        rowList: [...freshList, ...createRowList(createSymbolList(3, "L"), 400_000)],
      },
      symbolList: [...freshSymbolList, ...createSymbolList(3, "L")],
    });
    const overLimit = evaluateDataLag({
      latestRowTimes: {
        serverNowMs: SERVER_NOW_MS,
        rowList: [...freshList, ...createRowList(createSymbolList(4, "L"), 400_000)],
      },
      symbolList: [...freshSymbolList, ...createSymbolList(4, "L")],
    });

    expect(atLimit.isProblem).toBe(false);
    expect(overLimit.isProblem).toBe(true);
  });

  it("does not count a coin that lags exactly 5 minutes", () => {
    const verdict = evaluateDataLag({
      latestRowTimes: {
        serverNowMs: SERVER_NOW_MS,
        rowList: [
          ...createRowList(createSymbolList(5, "F"), 30_000),
          ...createRowList(createSymbolList(5, "L"), 300_000),
        ],
      },
      symbolList: [...createSymbolList(5, "F"), ...createSymbolList(5, "L")],
    });

    expect(verdict.laggardCount).toBe(0);
  });

  it("counts a coin without any row in the last 10 minutes as lagging by 10 minutes", () => {
    const verdict = evaluateDataLag({
      latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList: createRowList(createSymbolList(6, "F"), 30_000) },
      symbolList: [...createSymbolList(6, "F"), ...createSymbolList(4, "M")],
    });

    expect(verdict.laggardCount).toBe(4);
    expect(verdict.isProblem).toBe(true);
    expect(verdict.medianLagMs).toBe(30_000);
  });

  it("is not a problem when only a few coins have no rows", () => {
    const verdict = evaluateDataLag({
      latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList: createRowList(createSymbolList(97, "F"), 30_000) },
      symbolList: [...createSymbolList(97, "F"), ...createSymbolList(3, "M")],
    });

    expect(verdict.laggardCount).toBe(3);
    expect(verdict.isProblem).toBe(false);
  });

  it("is a problem when no coin has a row but the list is not empty", () => {
    const verdict = evaluateDataLag({
      latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList: [] },
      symbolList: createSymbolList(50, "M"),
    });

    expect(verdict.isProblem).toBe(true);
    expect(verdict.medianLagMs).toBe(600_000);
    expect(verdict.laggardCount).toBe(50);
    expect(verdict.worstList).toEqual([]);
  });

  it("is not a problem for an empty list of coins", () => {
    const verdict = evaluateDataLag({ latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList: [] }, symbolList: [] });

    expect(verdict).toEqual({ isProblem: false, medianLagMs: 0, laggardCount: 0, worstList: [] });
  });

  it("ignores rows of coins that left the list", () => {
    const verdict = evaluateDataLag({
      latestRowTimes: {
        serverNowMs: SERVER_NOW_MS,
        rowList: [
          { symbol: "AAAUSDT", lastTimeMs: SERVER_NOW_MS - 30_000 },
          { symbol: "OLD1USDT", lastTimeMs: SERVER_NOW_MS - 500_000 },
          { symbol: "OLD2USDT", lastTimeMs: SERVER_NOW_MS - 500_000 },
        ],
      },
      symbolList: ["AAAUSDT", "BBBUSDT"],
    });

    expect(verdict.worstList).toEqual([{ symbol: "AAAUSDT", lagMs: 30_000 }]);
    expect(verdict.laggardCount).toBe(1);
    expect(verdict.medianLagMs).toBe(315_000);
  });

  it("lists up to five worst coins, the largest lag first, ties by name", () => {
    const rowList: LatestRowTime[] = [
      { symbol: "DDDUSDT", lastTimeMs: SERVER_NOW_MS - 100_000 },
      { symbol: "BBBUSDT", lastTimeMs: SERVER_NOW_MS - 500_000 },
      { symbol: "AAAUSDT", lastTimeMs: SERVER_NOW_MS - 500_000 },
      { symbol: "CCCUSDT", lastTimeMs: SERVER_NOW_MS - 300_000 },
      { symbol: "EEEUSDT", lastTimeMs: SERVER_NOW_MS - 200_000 },
      { symbol: "FFFUSDT", lastTimeMs: SERVER_NOW_MS - 10_000 },
      { symbol: "GGGUSDT", lastTimeMs: SERVER_NOW_MS - 400_000 },
    ];
    const verdict = evaluateDataLag({
      latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList },
      symbolList: rowList.map((row) => row.symbol),
    });

    expect(verdict.worstList).toEqual([
      { symbol: "AAAUSDT", lagMs: 500_000 },
      { symbol: "BBBUSDT", lagMs: 500_000 },
      { symbol: "GGGUSDT", lagMs: 400_000 },
      { symbol: "CCCUSDT", lagMs: 300_000 },
      { symbol: "EEEUSDT", lagMs: 200_000 },
    ]);
  });
});

describe("createDataLagMonitor", () => {
  let harness: DataLagHarness;
  let monitor: DataLagMonitor;
  let recordList: ReturnType<typeof createMemoryLogger>["recordList"];

  function createMonitor(): DataLagMonitor {
    const memoryLogger = createMemoryLogger();

    recordList = memoryLogger.recordList;

    return createDataLagMonitor({
      readLatestRowTimeList: harness.readLatestRowTimeList,
      getSymbolList: () => harness.state.symbolList,
      getUptimeMs: () => harness.state.uptimeMs,
      healthMonitor: {
        handleDataLag: harness.handleDataLag,
        handleDataLagCheckFailed: harness.handleDataLagCheckFailed,
        handleDataLagCheckSucceeded: harness.handleDataLagCheckSucceeded,
      },
      logger: memoryLogger.logger,
    });
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(SERVER_NOW_MS);

    const state: DataLagHarness["state"] = {
      uptimeMs: 600_000,
      symbolList: ["AAAUSDT", "BBBUSDT", "CCCUSDT"],
      latestRowTimes: { serverNowMs: SERVER_NOW_MS, rowList: createRowList(["AAAUSDT", "BBBUSDT", "CCCUSDT"], 30_000) },
    };

    harness = {
      state,
      readLatestRowTimeList: vi.fn(() =>
        state.latestRowTimes instanceof Error
          ? Promise.reject(state.latestRowTimes)
          : Promise.resolve(state.latestRowTimes),
      ),
      handleDataLag: vi.fn(),
      handleDataLagCheckFailed: vi.fn(),
      handleDataLagCheckSucceeded: vi.fn(),
    };
    monitor = createMonitor();
  });

  afterEach(() => {
    monitor.stop();
    vi.useRealTimers();
  });

  it("checks once a minute and gives the verdict to the health monitor", async () => {
    monitor.start();
    await vi.advanceTimersByTimeAsync(59_999);

    expect(harness.readLatestRowTimeList).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(harness.readLatestRowTimeList).toHaveBeenCalledTimes(1);
    expect(harness.handleDataLag.mock.calls[0]?.[0]).toMatchObject({ isProblem: false, medianLagMs: 30_000 });

    await vi.advanceTimersByTimeAsync(60_000);

    expect(harness.readLatestRowTimeList).toHaveBeenCalledTimes(2);
    expect(harness.handleDataLag).toHaveBeenCalledTimes(2);
  });

  it("takes the current list of coins at every check", async () => {
    monitor.start();
    harness.state.symbolList = ["AAAUSDT", "BBBUSDT", "CCCUSDT"];
    await vi.advanceTimersByTimeAsync(60_000);
    harness.state.symbolList = createSymbolList(300, "M");
    await vi.advanceTimersByTimeAsync(60_000);

    expect(harness.handleDataLag.mock.calls[0]?.[0].isProblem).toBe(false);
    expect(harness.handleDataLag.mock.calls[1]?.[0].isProblem).toBe(true);
  });

  it("checks nothing during the first 10 minutes after the start", async () => {
    harness.state.uptimeMs = 599_999;
    monitor.start();
    await vi.advanceTimersByTimeAsync(180_000);

    expect(harness.readLatestRowTimeList).not.toHaveBeenCalled();
    expect(harness.handleDataLag).not.toHaveBeenCalled();

    harness.state.uptimeMs = 600_000;
    await vi.advanceTimersByTimeAsync(60_000);

    expect(harness.handleDataLag).toHaveBeenCalledTimes(1);
  });

  it("logs a warning and gives no verdict when the rows cannot be read, then carries on", async () => {
    harness.state.latestRowTimes = new Error("connection to postgres://user:secret@10.0.0.1:5432/db lost");
    monitor.start();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(harness.handleDataLag).not.toHaveBeenCalled();

    const warnRecord = recordList.find((record) => record.level === WARN_LEVEL);

    expect(warnRecord).toBeDefined();
    expect(JSON.stringify(warnRecord)).not.toContain("secret");
    expect(JSON.stringify(warnRecord)).toContain("postgres://***");

    await vi.advanceTimersByTimeAsync(180_000);

    expect(harness.handleDataLagCheckFailed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(harness.handleDataLagCheckFailed).toHaveBeenCalledTimes(1);

    harness.state.latestRowTimes = { serverNowMs: SERVER_NOW_MS, rowList: createRowList(["AAAUSDT"], 30_000) };
    await vi.advanceTimersByTimeAsync(60_000);

    expect(harness.handleDataLag).toHaveBeenCalledTimes(1);
  });

  it("raises the check problem after five failed reads in a row and clears it on the first good read", async () => {
    const failure = new Error("connection lost");

    harness.state.latestRowTimes = failure;
    monitor.start();
    await vi.advanceTimersByTimeAsync(4 * 60_000);

    expect(harness.handleDataLagCheckFailed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(harness.handleDataLagCheckFailed).toHaveBeenCalledTimes(1);
    expect(harness.handleDataLagCheckFailed).toHaveBeenLastCalledWith(failure);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(harness.handleDataLagCheckFailed).toHaveBeenCalledTimes(2);
    expect(harness.handleDataLagCheckSucceeded).not.toHaveBeenCalled();

    harness.state.latestRowTimes = { serverNowMs: SERVER_NOW_MS, rowList: createRowList(["AAAUSDT"], 30_000) };
    await vi.advanceTimersByTimeAsync(60_000);

    expect(harness.handleDataLagCheckSucceeded).toHaveBeenCalledTimes(1);

    harness.state.latestRowTimes = failure;
    await vi.advanceTimersByTimeAsync(4 * 60_000);

    expect(harness.handleDataLagCheckFailed).toHaveBeenCalledTimes(2);
  });

  it("keeps running when the health monitor throws", async () => {
    harness.handleDataLag.mockImplementationOnce(() => {
      throw new Error("handler failed");
    });
    monitor.start();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(harness.handleDataLag).toHaveBeenCalledTimes(2);
    expect(recordList.some((record) => record.level === ERROR_LEVEL && record.msg === "data lag check failed")).toBe(
      true,
    );
  });

  it("still removes its timer on stop after a check that failed", async () => {
    harness.handleDataLag.mockImplementationOnce(() => {
      throw new Error("handler failed");
    });
    monitor.start();
    await vi.advanceTimersByTimeAsync(60_000);
    monitor.stop();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives no verdict for a read that finishes after the stop", async () => {
    let finishRead: () => void = () => undefined;

    harness.readLatestRowTimeList.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = () => {
            resolve({ serverNowMs: SERVER_NOW_MS, rowList: [] });
          };
        }),
    );
    monitor.start();
    await vi.advanceTimersByTimeAsync(60_000);
    monitor.stop();
    finishRead();
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.handleDataLag).not.toHaveBeenCalled();
  });

  it("leaves no timer after the stop and does not check again", async () => {
    monitor.start();
    monitor.stop();

    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(180_000);

    expect(harness.readLatestRowTimeList).not.toHaveBeenCalled();
  });

  it("keeps one timer when started twice", () => {
    monitor.start();
    monitor.start();

    expect(vi.getTimerCount()).toBe(1);
  });

  it("does not keep the process alive with its timer", () => {
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    monitor.start();

    const timer = setTimeoutSpy.mock.results[0]?.value as NodeJS.Timeout;

    expect(timer.hasRef()).toBe(false);
    setTimeoutSpy.mockRestore();
  });
});
