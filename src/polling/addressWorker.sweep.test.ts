import pino from "pino";
import type { Logger } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ExchangeOutcomeEnum, SweepResultEnum } from "../shared/oiParser.types.js";
import { createAddressChannel } from "./addressChannel.js";
import { createAddressLimiter } from "./addressLimiter.js";
import { createAddressWorker } from "./addressWorker.js";
import type { CreateSweepFixtureArgs, RestoredCounter, SweepFixture } from "./addressWorker.sweep.testHelper.types.js";
import { INVALID_SYMBOL_ERROR_CODE } from "./exchangeErrorCode.js";
import {
  createExchangeResponse,
  createFakeBinanceClient,
  createRecordedChannelEvents,
} from "./fakeBinanceClient.testHelper.js";
import { createSymbolQueue } from "./symbolQueue.js";
import { buildSweepSchedule } from "./sweepSchedule.js";

const START_TIME = 1_800_000_000_000;
const DENSE_WINDOW_START_MS = 2400;
const DENSE_WINDOW_END_MS = 7600;
const DENSE_SWEEP_SHARE_PERCENT = 50;
const END_GUARD_MS = 2000;
const MAX_IN_FLIGHT_COUNT = 128;

function createLogger(logLineList: Record<string, unknown>[]): Logger {
  return pino(
    { level: "debug" },
    {
      write(line: string): void {
        logLineList.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  );
}

function createSymbolList(symbolCount: number): string[] {
  return Array.from({ length: symbolCount }, (_unused, index) => `SYM${String(index).padStart(3, "0")}USDT`);
}

function createSweepFixture(args: CreateSweepFixtureArgs): SweepFixture {
  const queue = createSymbolQueue();
  const logLineList: Record<string, unknown>[] = [];
  const unavailableDetailList: string[] = [];
  const restoredCount: RestoredCounter = { value: 0 };
  const clientList = Array.from({ length: args.addressCount }, (_unused, index) =>
    createFakeBinanceClient({ sourceAddress: `10.0.0.${String(index + 1)}` }),
  );
  const eventsList = clientList.map(() => createRecordedChannelEvents());
  const resultListByAddress: SweepResultEnum[][] = clientList.map(() => []);
  const durationListByAddress: number[][] = clientList.map(() => []);
  const carriedOverListByAddress: number[][] = clientList.map(() => []);
  const workerList = clientList.map((client, addressIndex) =>
    createAddressWorker({
      channel: createAddressChannel({
        client,
        limiter: createAddressLimiter({ sourceAddress: client.sourceAddress, weightPauseThreshold: 2000 }),
        events: eventsList[addressIndex] ?? createRecordedChannelEvents(),
        maxInFlightCount: args.maxInFlightCount ?? MAX_IN_FLIGHT_COUNT,
      }),
      queue,
      weightBudgetPerAddress: args.weightBudgetPerAddress,
      logger: createLogger(logLineList),
      onSample: () => undefined,
      sweep: {
        addressIndex,
        addressCount: args.addressCount,
        denseWindowStartMs: DENSE_WINDOW_START_MS,
        denseWindowEndMs: DENSE_WINDOW_END_MS,
        denseSweepSharePercent: DENSE_SWEEP_SHARE_PERCENT,
        endGuardMs: END_GUARD_MS,
        maxInFlightCount: args.maxInFlightCount ?? MAX_IN_FLIGHT_COUNT,
        onSweepResult: (result) => {
          resultListByAddress[addressIndex]?.push(result);
        },
        onSweepDuration: (durationMs) => {
          durationListByAddress[addressIndex]?.push(durationMs);
        },
        onSweepCarriedOver: (count) => {
          carriedOverListByAddress[addressIndex]?.push(count);
        },
        onScheduleUnavailable: (detail) => {
          unavailableDetailList.push(detail);
        },
        onScheduleRestored: () => {
          restoredCount.value += 1;
        },
      },
    }),
  );

  queue.replaceSymbolList(createSymbolList(args.symbolCount));

  return {
    clientList,
    workerList,
    eventsList,
    queue,
    resultListByAddress,
    durationListByAddress,
    carriedOverListByAddress,
    unavailableDetailList,
    restoredCount,
    logLineList,
  };
}

function countByTime(timeList: number[]): Map<number, number> {
  const countMap = new Map<number, number>();

  for (const time of timeList) {
    countMap.set(time, (countMap.get(time) ?? 0) + 1);
  }

  return countMap;
}

describe("createAddressWorker in sweep mode", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([1, 2, 3, 4])(
    "sends exactly sweeps-per-address times symbols requests per calendar minute with %i addresses, each sweep at its offset",
    async (addressCount) => {
      const symbolCount = 30;
      const weightBudgetPerAddress = 100;
      const fixture = createSweepFixture({ addressCount, symbolCount, weightBudgetPerAddress });
      const schedule = buildSweepSchedule({
        addressCount,
        symbolCount,
        budgetPerAddress: weightBudgetPerAddress,
        denseWindowStartMs: DENSE_WINDOW_START_MS,
        denseWindowEndMs: DENSE_WINDOW_END_MS,
        denseSweepSharePercent: DENSE_SWEEP_SHARE_PERCENT,
        endGuardMs: END_GUARD_MS,
      });

      for (const worker of fixture.workerList) {
        worker.start();
      }

      await vi.advanceTimersByTimeAsync(60_000 - 1);

      for (const worker of fixture.workerList) {
        await worker.stop();
      }

      expect(schedule.sweepsPerAddress).toBe(3);

      fixture.clientList.forEach((client, addressIndex) => {
        const expectedOffsetList = schedule.sweepList
          .filter((entry) => entry.addressIndex === addressIndex)
          .map((entry) => entry.offsetMs);
        const countByStartTime = countByTime(client.requestTimeList);

        expect(client.requestedSymbolList).toHaveLength(schedule.sweepsPerAddress * symbolCount);
        expect(client.requestedSymbolList.length).toBeLessThanOrEqual(weightBudgetPerAddress);
        expect([...countByStartTime.keys()].map((time) => time - START_TIME)).toEqual(expectedOffsetList);
        expect([...countByStartTime.values()]).toEqual(expectedOffsetList.map(() => symbolCount));
        expect(fixture.resultListByAddress[addressIndex]).toEqual(
          expectedOffsetList.map(() => SweepResultEnum.Completed),
        );
      });
    },
  );

  it("asks every symbol of the queue once per sweep, in queue order", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 5, weightBudgetPerAddress: 10 });
    const symbolList = createSymbolList(5);

    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_START_MS + 1);
    await fixture.workerList[0]?.stop();

    expect(fixture.clientList[0]?.requestedSymbolList).toEqual(symbolList);
  });

  it("never has more than 128 requests in flight and sends the whole list afterwards", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 300, weightBudgetPerAddress: 600 });
    const client = fixture.clientList[0];

    client?.hangAll();
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_START_MS + 1);

    expect(client?.getPendingCount()).toBeGreaterThan(100);
    expect(client?.getPendingCount()).toBeLessThanOrEqual(MAX_IN_FLIGHT_COUNT);

    client?.releaseAll();
    await vi.advanceTimersByTimeAsync(1000);

    expect(client?.requestedSymbolList).toEqual(createSymbolList(300));
    expect(client?.getPendingCount()).toBe(0);

    await fixture.workerList[0]?.stop();
  });

  it("skips a sweep while the address is paused and counts it", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 3, weightBudgetPerAddress: 6 });
    const client = fixture.clientList[0];

    client?.enqueueResponse(
      createExchangeResponse({ outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 20_000 }),
    );
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_END_MS + 1000);
    await fixture.workerList[0]?.stop();

    expect(client?.requestedSymbolList).toHaveLength(3);
    expect(fixture.resultListByAddress[0]).toEqual([SweepResultEnum.Completed, SweepResultEnum.SkippedByPause]);
  });

  it("does not skip a sweep while the previous one is unfinished and carries the unsent coins over without duplicates", async () => {
    const fixture = createSweepFixture({
      addressCount: 1,
      symbolCount: 5,
      weightBudgetPerAddress: 12,
      maxInFlightCount: 3,
    });
    const client = fixture.clientList[0];
    const symbolList = createSymbolList(5);

    client?.hangAll();
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_END_MS + 1000);

    expect(client?.requestedSymbolList).toEqual(symbolList.slice(0, 2));
    expect(fixture.resultListByAddress[0]).toEqual([]);
    expect(fixture.carriedOverListByAddress[0]).toEqual([3]);

    client?.releaseAll();
    await vi.advanceTimersByTimeAsync(0);
    await fixture.workerList[0]?.stop();

    expect(client?.requestedSymbolList).toEqual(symbolList);
    expect(fixture.resultListByAddress[0]).toEqual([SweepResultEnum.Completed, SweepResultEnum.Completed]);
    expect(fixture.durationListByAddress[0]).toEqual([
      DENSE_WINDOW_END_MS + 1000 - DENSE_WINDOW_START_MS,
      DENSE_WINDOW_END_MS + 1000 - DENSE_WINDOW_END_MS,
    ]);
  });

  it("sends the coins left over from the previous sweep before the coins added later", async () => {
    const fixture = createSweepFixture({
      addressCount: 1,
      symbolCount: 5,
      weightBudgetPerAddress: 12,
      maxInFlightCount: 3,
    });
    const client = fixture.clientList[0];
    const symbolList = createSymbolList(5);

    client?.hangAll();
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_START_MS + 1);
    fixture.queue.replaceSymbolList([...symbolList, "NEWUSDT"]);
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_END_MS - DENSE_WINDOW_START_MS);

    expect(fixture.carriedOverListByAddress[0]).toEqual([3]);

    client?.releaseAll();
    await vi.advanceTimersByTimeAsync(0);
    await fixture.workerList[0]?.stop();

    expect(client?.requestedSymbolList).toEqual([...symbolList, "NEWUSDT"]);
  });

  it("sends at most sweeps-per-address times symbols requests per calendar minute while responses are slow", async () => {
    const symbolCount = 5;
    const weightBudgetPerAddress = 12;
    const fixture = createSweepFixture({
      addressCount: 1,
      symbolCount,
      weightBudgetPerAddress,
      maxInFlightCount: 3,
    });
    const client = fixture.clientList[0];
    const sweepsPerAddress = Math.floor(weightBudgetPerAddress / symbolCount);

    client?.setResponseDelayMs(3000);
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(3 * 60_000 - 1);
    await fixture.workerList[0]?.stop();

    const requestCountByMinute = [0, 1, 2].map(
      (minuteIndex) =>
        (client?.requestTimeList ?? []).filter(
          (time) => time >= START_TIME + minuteIndex * 60_000 && time < START_TIME + (minuteIndex + 1) * 60_000,
        ).length,
    );

    expect(fixture.carriedOverListByAddress[0]?.length).toBeGreaterThan(0);
    expect(fixture.resultListByAddress[0]?.every((result) => result === SweepResultEnum.Completed)).toBe(true);
    expect(fixture.resultListByAddress[0]).toHaveLength(3 * sweepsPerAddress);

    for (const requestCount of requestCountByMinute) {
      expect(requestCount).toBeLessThanOrEqual(sweepsPerAddress * symbolCount);
    }
  });

  it("removes a coin that left the list from the queue", async () => {
    const fixture = createSweepFixture({
      addressCount: 1,
      symbolCount: 5,
      weightBudgetPerAddress: 12,
      maxInFlightCount: 3,
    });
    const client = fixture.clientList[0];
    const symbolList = createSymbolList(5);

    client?.hangAll();
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_START_MS + 1);
    fixture.queue.replaceSymbolList([symbolList[0] ?? "", symbolList[1] ?? "", symbolList[4] ?? ""]);
    client?.releaseAll();
    await vi.advanceTimersByTimeAsync(0);
    await fixture.workerList[0]?.stop();

    expect(client?.requestedSymbolList).toEqual([symbolList[0], symbolList[1], symbolList[4]]);
  });

  it("clears the queue of an address that goes on pause", async () => {
    const fixture = createSweepFixture({
      addressCount: 1,
      symbolCount: 5,
      weightBudgetPerAddress: 12,
      maxInFlightCount: 3,
    });
    const client = fixture.clientList[0];
    const symbolList = createSymbolList(5);

    client?.hangAll();
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_START_MS + 1);
    client?.releaseAll(
      createExchangeResponse({ outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 20_000 }),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(client?.requestedSymbolList).toEqual(symbolList.slice(0, 2));
    expect(fixture.resultListByAddress[0]).toEqual([SweepResultEnum.SkippedByPause]);

    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_END_MS);

    expect(fixture.resultListByAddress[0]).toEqual([SweepResultEnum.SkippedByPause, SweepResultEnum.SkippedByPause]);

    await vi.advanceTimersByTimeAsync(60_000 - DENSE_WINDOW_END_MS + DENSE_WINDOW_START_MS + 1);
    await fixture.workerList[0]?.stop();

    expect(client?.requestedSymbolList.slice(2, 4)).toEqual([symbolList[0], symbolList[1]]);
  });

  it("reports the sweep duration from the start of the sweep to the answer of its last request", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 4, weightBudgetPerAddress: 8 });
    const client = fixture.clientList[0];

    client?.setResponseDelayMs(500);
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_START_MS + 1000);
    await fixture.workerList[0]?.stop();

    expect(fixture.durationListByAddress[0]).toEqual([500]);
    expect(fixture.carriedOverListByAddress[0]).toEqual([]);
  });

  it("excludes a symbol rejected with the invalid symbol code and does not ask it again", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 3, weightBudgetPerAddress: 6 });
    const client = fixture.clientList[0];

    client?.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.Rejected,
        httpStatus: 400,
        errorCode: INVALID_SYMBOL_ERROR_CODE,
      }),
    );
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_END_MS + 1);
    await fixture.workerList[0]?.stop();

    const symbolList = createSymbolList(3);

    expect(fixture.queue.getSize()).toBe(2);
    expect(client?.requestedSymbolList).toEqual([...symbolList, symbolList[1], symbolList[2]]);
  });

  it("does not retry a failed or rejected request inside the same sweep", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 3, weightBudgetPerAddress: 6 });
    const client = fixture.clientList[0];

    client?.enqueueResponse(
      createExchangeResponse({ outcome: ExchangeOutcomeEnum.Failed, httpStatus: null, errorText: "socket" }),
    );
    client?.enqueueResponse(
      createExchangeResponse({ outcome: ExchangeOutcomeEnum.Rejected, httpStatus: 400, errorCode: -1102 }),
    );
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_START_MS + 1000);
    await fixture.workerList[0]?.stop();

    expect(client?.requestedSymbolList).toEqual(createSymbolList(3));
    expect(fixture.queue.getSize()).toBe(3);
  });

  it("recalculates the schedule when the symbol list changes", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 3, weightBudgetPerAddress: 6 });
    const client = fixture.clientList[0];

    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_END_MS + 1000);

    expect(client?.requestedSymbolList).toHaveLength(6);

    fixture.queue.replaceSymbolList(createSymbolList(2));
    await vi.advanceTimersByTimeAsync(60_000 - DENSE_WINDOW_END_MS - 1000 + DENSE_WINDOW_START_MS + 1000);
    await fixture.workerList[0]?.stop();

    const secondMinuteTimeList = [...countByTime(client?.requestTimeList ?? []).keys()].filter(
      (time) => time >= START_TIME + 60_000,
    );

    expect(secondMinuteTimeList.map((time) => time - START_TIME - 60_000)).toEqual([DENSE_WINDOW_START_MS]);
    expect(client?.requestedSymbolList.slice(6, 8)).toEqual(createSymbolList(2));
  });

  it("falls back to round polling with one alert when the symbols do not fit into the budget and returns when they do", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 3, weightBudgetPerAddress: 2 });
    const client = fixture.clientList[0];

    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(1000);

    expect(fixture.unavailableDetailList).toHaveLength(1);
    expect(fixture.unavailableDetailList[0]).toContain("do not fit");
    expect(client?.requestedSymbolList.length).toBeGreaterThanOrEqual(1);
    expect(fixture.resultListByAddress[0]).toEqual([]);

    await vi.advanceTimersByTimeAsync(20_000);

    expect(fixture.unavailableDetailList).toHaveLength(1);
    expect(fixture.restoredCount.value).toBe(0);

    fixture.queue.replaceSymbolList(createSymbolList(1));
    await vi.advanceTimersByTimeAsync(6000);

    expect(fixture.restoredCount.value).toBe(1);

    const requestCountAtRestore = client?.requestedSymbolList.length ?? 0;

    await vi.advanceTimersByTimeAsync(60_000);
    await fixture.workerList[0]?.stop();

    expect(fixture.unavailableDetailList).toHaveLength(1);
    expect(fixture.resultListByAddress[0]?.length).toBeGreaterThanOrEqual(1);
    expect((client?.requestedSymbolList.length ?? 0) - requestCountAtRestore).toBeLessThanOrEqual(2);
  });

  it("sends nothing after stop and leaves no timers", async () => {
    const fixture = createSweepFixture({ addressCount: 2, symbolCount: 3, weightBudgetPerAddress: 6 });

    for (const worker of fixture.workerList) {
      worker.start();
    }

    await vi.advanceTimersByTimeAsync(1000);

    for (const worker of fixture.workerList) {
      await worker.stop();
    }

    await vi.advanceTimersByTimeAsync(120_000);

    expect(fixture.clientList.map((client) => client.requestedSymbolList.length)).toEqual([0, 0]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for requests in flight when stopping", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 3, weightBudgetPerAddress: 6 });
    const client = fixture.clientList[0];
    let isStopped = false;

    client?.hangAll();
    fixture.workerList[0]?.start();
    await vi.advanceTimersByTimeAsync(DENSE_WINDOW_START_MS + 1);

    const stopPromise = fixture.workerList[0]?.stop().then(() => {
      isStopped = true;
    });

    await vi.advanceTimersByTimeAsync(1000);

    expect(isStopped).toBe(false);

    client?.releaseAll();
    await stopPromise;

    expect(isStopped).toBe(true);
    expect(fixture.resultListByAddress[0]).toEqual([]);
  });
});
