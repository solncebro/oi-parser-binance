import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ExchangeOutcomeEnum, SweepResultEnum } from "../shared/oiParser.types.js";
import {
  countRequestsInMinute,
  createSweepFixture,
  createSymbolList,
  enqueueFailureForSymbol,
  enqueueFailures,
  getFirstClient,
  getFirstWorker,
  START_TIME,
} from "./addressWorker.sweep.testHelper.js";
import { createExchangeResponse, createOpenInterestOkResponse } from "./fakeBinanceClient.testHelper.js";

const MINUTE_MS = 60_000;

describe("createAddressWorker in sweep mode, resilience", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries a failed request once inside the same sweep and not a second time", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 3, weightBudgetPerAddress: 6 });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);
    const symbolList = createSymbolList(3);

    enqueueFailureForSymbol(client, symbolList[0] ?? "", 20);
    worker.start();
    await vi.advanceTimersByTimeAsync(7000);

    expect(client.requestedSymbolList).toEqual([...symbolList, symbolList[0]]);

    await worker.stop();
  });

  it("sends the retry only within the minute budget", async () => {
    const symbolCount = 3;
    const weightBudgetPerAddress = 6;
    const fixture = createSweepFixture({ addressCount: 1, symbolCount, weightBudgetPerAddress });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);
    const symbolList = createSymbolList(symbolCount);

    enqueueFailureForSymbol(client, symbolList[0] ?? "", 200);
    worker.start();
    await vi.advanceTimersByTimeAsync(3 * MINUTE_MS - 1);
    await worker.stop();

    const requestTimeList = client.requestTimeList;
    const firstSymbolRequestCount = client.requestedSymbolList.filter((symbol) => symbol === symbolList[0]).length;

    expect(firstSymbolRequestCount).toBeGreaterThan(symbolCount);
    expect(countRequestsInMinute(requestTimeList, 0)).toBe(weightBudgetPerAddress);

    for (const minuteIndex of [0, 1, 2]) {
      expect(countRequestsInMinute(requestTimeList, minuteIndex)).toBeLessThanOrEqual(weightBudgetPerAddress);
    }
  });

  it("never sends more than the budget in a calendar minute when the end of one minute is slow and the next one is fast", async () => {
    const weightBudgetPerAddress = 20;
    const fixture = createSweepFixture({
      addressCount: 1,
      symbolCount: 5,
      weightBudgetPerAddress,
      maxInFlightCount: 3,
    });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);

    worker.start();
    await vi.advanceTimersByTimeAsync(50_000);
    client.setResponseDelayMs(3000);
    await vi.advanceTimersByTimeAsync(10_000);
    client.setResponseDelayMs(0);
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS - 1);
    await worker.stop();

    const requestTimeList = client.requestTimeList;

    for (const minuteIndex of [0, 1, 2]) {
      expect(countRequestsInMinute(requestTimeList, minuteIndex)).toBeLessThanOrEqual(weightBudgetPerAddress);
    }

    expect(countRequestsInMinute(requestTimeList, 1)).toBe(weightBudgetPerAddress);
  });

  it("keeps the minute budget when the symbol list grows in the middle of a minute", async () => {
    const weightBudgetPerAddress = 20;
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 5, weightBudgetPerAddress });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);

    worker.start();
    await vi.advanceTimersByTimeAsync(20_000);
    fixture.queue.replaceSymbolList(createSymbolList(6));
    await vi.advanceTimersByTimeAsync(MINUTE_MS - 20_001);
    await worker.stop();

    const requestTimeList = client.requestTimeList;

    expect(client.requestedSymbolList.length).toBeGreaterThan(weightBudgetPerAddress - 1);
    expect(countRequestsInMinute(requestTimeList, 0)).toBe(weightBudgetPerAddress);
  });

  it("keeps the minute budget after returning from round polling in the middle of a minute", async () => {
    const weightBudgetPerAddress = 20;
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 25, weightBudgetPerAddress });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);

    worker.start();
    await vi.advanceTimersByTimeAsync(46_000);

    expect(fixture.unavailableDetailList).toHaveLength(1);

    fixture.queue.replaceSymbolList(createSymbolList(5));
    await vi.advanceTimersByTimeAsync(MINUTE_MS - 46_001);
    await worker.stop();

    expect(fixture.restoredCount.value).toBe(1);
    expect(countRequestsInMinute(client.requestTimeList, 0)).toBe(weightBudgetPerAddress);
  });

  it("keeps the queue through a short pause in the middle of a sweep and sends the rest when the pause ends", async () => {
    const symbolCount = 30;
    const fixture = createSweepFixture({
      addressCount: 1,
      symbolCount,
      weightBudgetPerAddress: 100,
      maxInFlightCount: 3,
    });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);

    enqueueFailures(client, 20);
    worker.start();
    await vi.advanceTimersByTimeAsync(7000);
    await worker.stop();

    const requestedSymbolSet = new Set(client.requestedSymbolList);
    const lastRequestTime = Math.max(...client.requestTimeList);

    expect(requestedSymbolSet.size).toBe(symbolCount);
    expect(lastRequestTime).toBeGreaterThanOrEqual(START_TIME + 3400);
    expect(fixture.resultListByAddress[0]).toEqual([SweepResultEnum.Completed]);
  });

  it("enqueues the sweep when a short pause covers the sweep moment and sends it after the pause", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 3, weightBudgetPerAddress: 6 });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);

    client.enqueueResponse(
      createExchangeResponse({ outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 6000 }),
    );
    worker.start();
    await vi.advanceTimersByTimeAsync(8000);

    expect(client.requestedSymbolList).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(1000);
    await worker.stop();

    const secondSweepTimeList = client.requestTimeList.slice(3);

    expect(client.requestedSymbolList).toEqual([...createSymbolList(3), ...createSymbolList(3)]);
    expect(secondSweepTimeList.every((time) => time >= START_TIME + 8400)).toBe(true);
    expect(fixture.resultListByAddress[0]).toEqual([SweepResultEnum.Completed, SweepResultEnum.Completed]);
  });

  it("clears the queue when the pause outlasts the next sweep moment", async () => {
    const fixture = createSweepFixture({
      addressCount: 1,
      symbolCount: 5,
      weightBudgetPerAddress: 12,
      maxInFlightCount: 3,
    });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);
    const symbolList = createSymbolList(5);

    client.hangAll();
    worker.start();
    await vi.advanceTimersByTimeAsync(2500);
    client.releaseAll(
      createExchangeResponse({ outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 70_000 }),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(fixture.resultListByAddress[0]).toEqual([SweepResultEnum.SkippedByPause]);

    await vi.advanceTimersByTimeAsync(40_000);

    expect(client.requestedSymbolList).toEqual(symbolList.slice(0, 2));
    expect(fixture.carriedOverListByAddress[0]).toEqual([]);

    await worker.stop();
  });

  it("restarts the schedule from the current time when the clock moves back by ten minutes", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 3, weightBudgetPerAddress: 6 });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);

    worker.start();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    const requestCountBefore = client.requestedSymbolList.length;
    const movedBackAt = Date.now() - 600_000;

    vi.setSystemTime(movedBackAt);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await worker.stop();

    const requestTimeList = client.requestTimeList;
    const requestCountAfter = requestTimeList.filter((time) => time >= movedBackAt).length;

    expect(requestCountBefore).toBe(6);
    expect(requestCountAfter).toBeGreaterThanOrEqual(6);
    expect(
      fixture.logLineList.some(
        (line) => line.msg === "Server clock moved backwards, the sweep schedule restarts from the current time",
      ),
    ).toBe(true);
  });

  it("does not count a sweep as skipped when everything was already sent before the pause", async () => {
    const fixture = createSweepFixture({ addressCount: 1, symbolCount: 3, weightBudgetPerAddress: 6 });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);

    client.enqueueResponse(
      createExchangeResponse({ outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 70_000 }),
    );

    for (let index = 0; index < 2; index += 1) {
      client.enqueueReply((symbol) => {
        const answer = createOpenInterestOkResponse(symbol);

        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(answer);
          }, 6000);
        });
      });
    }

    worker.start();
    await vi.advanceTimersByTimeAsync(9000);
    await worker.stop();

    expect(client.requestedSymbolList).toHaveLength(3);
    expect(fixture.resultListByAddress[0]).toEqual([SweepResultEnum.SkippedByPause, SweepResultEnum.Completed]);
  });
});
