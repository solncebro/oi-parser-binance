import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import type { LogRecord } from "../health/memoryLogger.testHelper.types.js";
import { createKlineRetentionCleaner } from "./klineRetentionCleaner.js";
import type { KlineRetentionCleaner } from "./klineRetentionCleaner.types.js";
import type { FakeRetentionStoreState } from "./klineRetentionCleaner.testHelper.types.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const NOW_MS = Date.UTC(2026, 11, 16, 10, 30, 45, 500);
const MINUTE_START_MS = Date.UTC(2026, 11, 16, 10, 30, 0, 0);
const INFO_LEVEL = 30;
const WARN_LEVEL = 40;
const FIRST_PASS_DELAY_MS = 5 * MINUTE_MS;
const PASS_INTERVAL_MS = 60 * MINUTE_MS;
const SYMBOL_PAUSE_MS = 100;

function createFakeStore(): FakeRetentionStoreState {
  const state: FakeRetentionStoreState = {
    store: {
      readSymbolList: () => Promise.reject(new Error("not wired")),
      deleteRowsBefore: () => Promise.reject(new Error("not wired")),
      close: () => Promise.resolve(),
    },
    symbolList: ["AAAUSDT", "BBBUSDT", "CCCUSDT"],
    readSymbolList: vi.fn(() => Promise.resolve(state.symbolList)),
    deleteRowsBefore: vi.fn((args) => {
      const failure = state.failureBySymbol.get(args.symbol);

      return failure === undefined ? Promise.resolve(state.deletedRowCountPerCall) : Promise.reject(failure);
    }),
    failureBySymbol: new Map(),
    deletedRowCountPerCall: 10,
  };

  state.store = {
    readSymbolList: state.readSymbolList,
    deleteRowsBefore: state.deleteRowsBefore,
    close: () => Promise.resolve(),
  };

  return state;
}

describe("createKlineRetentionCleaner", () => {
  let fakeStore: FakeRetentionStoreState;
  let cleaner: KlineRetentionCleaner;
  let recordList: LogRecord[];

  function createCleaner(symbolPauseMs?: number): KlineRetentionCleaner {
    const memoryLogger = createMemoryLogger();

    recordList = memoryLogger.recordList;

    return createKlineRetentionCleaner({ store: fakeStore.store, logger: memoryLogger.logger, symbolPauseMs });
  }

  function listRecordByLevel(level: number): LogRecord[] {
    return recordList.filter((record) => record.level === level);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(NOW_MS);
    fakeStore = createFakeStore();
    cleaner = createCleaner();
  });

  afterEach(() => {
    cleaner.stop();
    vi.useRealTimers();
  });

  it("does nothing during the first five minutes and starts the first pass at five minutes", async () => {
    cleaner.start();
    await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS - 1);

    expect(fakeStore.readSymbolList).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(1);
  });

  it("deletes rows older than exactly fourteen days from the start of the current minute, in every coin", async () => {
    cleaner.start();
    await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS);
    await vi.advanceTimersByTimeAsync(SYMBOL_PAUSE_MS * 3);

    expect(fakeStore.deleteRowsBefore.mock.calls.map(([callArgs]) => callArgs)).toEqual([
      { symbol: "AAAUSDT", beforeTimeMs: MINUTE_START_MS + FIRST_PASS_DELAY_MS - 14 * DAY_MS },
      { symbol: "BBBUSDT", beforeTimeMs: MINUTE_START_MS + FIRST_PASS_DELAY_MS - 14 * DAY_MS },
      { symbol: "CCCUSDT", beforeTimeMs: MINUTE_START_MS + FIRST_PASS_DELAY_MS - 14 * DAY_MS },
    ]);
  });

  it("takes one cutoff for the whole pass even when the minute changes during the pass", async () => {
    fakeStore.symbolList = Array.from({ length: 1000 }, (_value, index) => `C${String(index).padStart(4, "0")}USDT`);
    cleaner.start();
    await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS);
    await vi.advanceTimersByTimeAsync(SYMBOL_PAUSE_MS * 1000);

    const cutoffTimeList = new Set(fakeStore.deleteRowsBefore.mock.calls.map(([callArgs]) => callArgs.beforeTimeMs));

    expect(fakeStore.deleteRowsBefore).toHaveBeenCalledTimes(1000);
    expect(cutoffTimeList.size).toBe(1);
  });

  it("writes one record with the total and the cutoff after the pass", async () => {
    cleaner.start();
    await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS + SYMBOL_PAUSE_MS * 3);

    const infoRecordList = listRecordByLevel(INFO_LEVEL);

    expect(infoRecordList).toHaveLength(1);
    expect(infoRecordList[0]).toMatchObject({
      msg: "Old klines deleted",
      deletedRowCount: 30,
      symbolCount: 3,
      cutoffTime: "2026-12-02 10:35:00 UTC",
      durationMs: SYMBOL_PAUSE_MS * 3,
    });
    expect(listRecordByLevel(WARN_LEVEL)).toEqual([]);
  });

  it("warns once on a failure at the second coin, masks the connection string and retries in an hour", async () => {
    fakeStore.failureBySymbol.set("BBBUSDT", new Error("connection to postgres://user:secret@10.0.0.1:5432/db lost"));
    cleaner.start();
    await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS + SYMBOL_PAUSE_MS);

    const warnRecordList = listRecordByLevel(WARN_LEVEL);

    expect(warnRecordList).toHaveLength(1);
    expect(warnRecordList[0]).toMatchObject({
      msg: "Old kline cleanup failed, the next pass will retry",
      deletedRowCount: 10,
    });
    expect(String(warnRecordList[0]?.errorText)).toContain("postgres://***");
    expect(String(warnRecordList[0]?.errorText)).not.toContain("secret");
    expect(listRecordByLevel(INFO_LEVEL)).toEqual([]);
    expect(fakeStore.deleteRowsBefore).toHaveBeenCalledTimes(2);

    fakeStore.failureBySymbol.clear();
    await vi.advanceTimersByTimeAsync(PASS_INTERVAL_MS - 1);

    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(SYMBOL_PAUSE_MS * 3);

    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(2);
    expect(listRecordByLevel(INFO_LEVEL)).toHaveLength(1);
  });

  it("warns and retries in an hour when the list of coins cannot be read", async () => {
    fakeStore.readSymbolList.mockRejectedValueOnce(new Error("timeout"));
    cleaner.start();
    await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS);

    expect(listRecordByLevel(WARN_LEVEL)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(PASS_INTERVAL_MS + SYMBOL_PAUSE_MS * 3);

    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(2);
    expect(fakeStore.deleteRowsBefore).toHaveBeenCalledTimes(3);
  });

  it("counts the next pass from the end of the previous one, so a long pass never overlaps the next", async () => {
    const longPauseMs = 30 * MINUTE_MS;
    const passEndMs = FIRST_PASS_DELAY_MS + 3 * longPauseMs;

    cleaner = createCleaner(longPauseMs);
    cleaner.start();
    await vi.advanceTimersByTimeAsync(passEndMs - 1);

    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(1);
    expect(listRecordByLevel(INFO_LEVEL)).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);

    expect(listRecordByLevel(INFO_LEVEL)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(PASS_INTERVAL_MS - 1);

    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);

    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(2);
  });

  it("stops in the middle of a pass: no more deletions and no warning", async () => {
    cleaner.start();
    await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS + SYMBOL_PAUSE_MS / 2);

    expect(fakeStore.deleteRowsBefore).toHaveBeenCalledTimes(1);

    cleaner.stop();
    await vi.advanceTimersByTimeAsync(PASS_INTERVAL_MS * 3);

    expect(fakeStore.deleteRowsBefore).toHaveBeenCalledTimes(1);
    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(1);
    expect(listRecordByLevel(WARN_LEVEL)).toEqual([]);
    expect(listRecordByLevel(INFO_LEVEL)).toEqual([]);
  });

  it("writes no warning when the query is torn down by the stop", async () => {
    let rejectDelete: (error: Error) => void = () => undefined;

    fakeStore.deleteRowsBefore.mockImplementationOnce(
      () =>
        new Promise<number>((_resolve, reject) => {
          rejectDelete = reject;
        }),
    );
    cleaner.start();
    await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS);
    cleaner.stop();
    rejectDelete(new Error("Connection terminated"));
    await vi.advanceTimersByTimeAsync(PASS_INTERVAL_MS * 2);

    expect(listRecordByLevel(WARN_LEVEL)).toEqual([]);
    expect(fakeStore.deleteRowsBefore).toHaveBeenCalledTimes(1);
    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(1);
  });

  it("ignores a second start while running", async () => {
    cleaner.start();
    cleaner.start();
    await vi.advanceTimersByTimeAsync(FIRST_PASS_DELAY_MS + SYMBOL_PAUSE_MS * 3);

    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(1);
    expect(fakeStore.deleteRowsBefore).toHaveBeenCalledTimes(3);
    expect(listRecordByLevel(INFO_LEVEL)).toHaveLength(1);
  });
});
