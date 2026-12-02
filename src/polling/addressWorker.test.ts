import pino from "pino";
import type { Logger } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";

import { AddressPauseReasonEnum, ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { BinancePublicClient, ExchangeResponse, OiSample, OpenInterestReading } from "../shared/oiParser.types.js";
import { createAddressChannel } from "./addressChannel.js";
import { createAddressLimiter } from "./addressLimiter.js";
import { createAddressWorker } from "./addressWorker.js";
import { INVALID_SYMBOL_ERROR_CODE } from "./exchangeErrorCode.js";
import {
  createExchangeResponse,
  createFakeBinanceClient,
  createOpenInterestOkResponse,
  createRecordedChannelEvents,
} from "./fakeBinanceClient.testHelper.js";
import { createSymbolQueue } from "./symbolQueue.js";
import type { CreateWorkerFixtureArgs, FailureSeriesFixture, WorkerFixture } from "./addressWorker.testHelper.types.js";

const START_TIME = 1_800_000_000_000;
const SYMBOL_LIST = ["AAAUSDT", "BBBUSDT", "CCCUSDT"];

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

function createWorkerFixture(args: CreateWorkerFixtureArgs): WorkerFixture {
  const client = createFakeBinanceClient({ sourceAddress: "10.0.0.5" });
  const queue = createSymbolQueue();
  const sampleList: OiSample[] = [];
  const logLineList: Record<string, unknown>[] = [];
  const channel = createAddressChannel({
    client,
    limiter: createAddressLimiter({ sourceAddress: "10.0.0.5", weightPauseThreshold: 2000 }),
    events: createRecordedChannelEvents(),
    maxInFlightCount: args.maxInFlightCount ?? 64,
  });
  const worker = createAddressWorker({
    channel,
    queue,
    weightBudgetPerAddress: args.weightBudgetPerAddress,
    logger: createLogger(logLineList),
    onSample(sample: OiSample): void {
      sampleList.push(sample);

      if (args.onSampleError !== undefined) {
        throw args.onSampleError;
      }
    },
  });

  queue.replaceSymbolList(SYMBOL_LIST);

  return { client, queue, worker, sampleList, logLineList };
}

describe("createAddressWorker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([2100, 1200])("sends %i requests in one minute", async (weightBudgetPerAddress) => {
    const { client, worker } = createWorkerFixture({ weightBudgetPerAddress });

    worker.start();
    await vi.advanceTimersByTimeAsync(60_000);
    await worker.stop();

    expect(Math.abs(client.requestedSymbolList.length - weightBudgetPerAddress)).toBeLessThanOrEqual(1);
  });

  it("takes symbols from the queue in circle order", async () => {
    const { client, worker } = createWorkerFixture({ weightBudgetPerAddress: 1200 });

    worker.start();
    await vi.advanceTimersByTimeAsync(260);
    await worker.stop();

    expect(client.requestedSymbolList.slice(0, 5)).toEqual(["AAAUSDT", "BBBUSDT", "CCCUSDT", "AAAUSDT", "BBBUSDT"]);
  });

  it.each([1000, 5000, 60_000])(
    "sends exactly three requests in a burst after the clock jumped forward by %i ms",
    async (jumpMs) => {
      const { client, worker } = createWorkerFixture({ weightBudgetPerAddress: 2100 });
      const sendIntervalMs = 60_000 / 2100;

      worker.start();
      await vi.advanceTimersByTimeAsync(1000);

      const jumpTime = Date.now() + jumpMs;

      vi.setSystemTime(jumpTime);
      await vi.advanceTimersByTimeAsync(1000);
      await worker.stop();

      const afterJumpTimeList = client.requestTimeList.filter((time) => time >= jumpTime);
      const firstAfterJumpTime = afterJumpTimeList[0] ?? 0;
      const burstList = afterJumpTimeList.filter((time) => time < firstAfterJumpTime + 5);
      const regularList = afterJumpTimeList.filter((time) => time >= firstAfterJumpTime + 5);

      expect(burstList).toHaveLength(3);
      expect(regularList.length).toBeLessThanOrEqual(Math.ceil(1000 / sendIntervalMs));
      expect(regularList.length).toBeGreaterThanOrEqual(Math.floor(900 / sendIntervalMs));
    },
  );

  it("keeps the normal pace without a pause or a burst after the clock moved back by ten seconds", async () => {
    const { client, worker } = createWorkerFixture({ weightBudgetPerAddress: 2100 });

    worker.start();
    await vi.advanceTimersByTimeAsync(1000);

    const moveBackTime = Date.now() - 10_000;
    const requestCountBefore = client.requestedSymbolList.length;

    vi.setSystemTime(moveBackTime);
    await vi.advanceTimersByTimeAsync(1000);
    await worker.stop();

    const afterMoveTimeList = client.requestTimeList.slice(requestCountBefore);
    const firstAfterMoveTime = afterMoveTimeList[0] ?? 0;

    expect(Math.abs(afterMoveTimeList.length - 35)).toBeLessThanOrEqual(1);
    expect(firstAfterMoveTime - moveBackTime).toBeLessThanOrEqual(30);
    expect(afterMoveTimeList.filter((time) => time < firstAfterMoveTime + 5)).toHaveLength(1);
  });

  it("takes no symbol while the channel is closed and resumes when it opens", async () => {
    const { client, worker, queue } = createWorkerFixture({ weightBudgetPerAddress: 2100 });
    client.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.RateLimited,
        httpStatus: 429,
        retryAfterMs: 10_000,
      }),
    );

    worker.start();
    await vi.advanceTimersByTimeAsync(9000);

    expect(client.requestedSymbolList).toEqual(["AAAUSDT"]);

    await vi.advanceTimersByTimeAsync(2000);
    await worker.stop();

    expect(client.requestedSymbolList.slice(0, 3)).toEqual(["AAAUSDT", "BBBUSDT", "CCCUSDT"]);
    expect(client.requestedSymbolList.length).toBeGreaterThan(10);
    expect(queue.getSize()).toBe(3);
  });

  it("does not take a symbol from the queue while sending is not allowed", async () => {
    const { client, worker, queue } = createWorkerFixture({ weightBudgetPerAddress: 2100 });
    const takeNextSpy = vi.spyOn(queue, "takeNext");
    client.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.RateLimited,
        httpStatus: 429,
        retryAfterMs: 10_000,
      }),
    );

    worker.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(takeNextSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(9000);

    expect(takeNextSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);
    await worker.stop();

    expect(takeNextSpy.mock.calls.length).toBeGreaterThan(1);
  });

  it("passes an Ok response to the sample handler with the right fields", async () => {
    const { client, worker, sampleList } = createWorkerFixture({ weightBudgetPerAddress: 1200 });
    client.enqueueResponse({
      ...createOpenInterestOkResponse("AAAUSDT", 4321.5),
      value: { symbol: "AAAUSDT", openInterest: 4321.5, exchangeTime: START_TIME - 700 },
      receivedAt: START_TIME + 40,
    });

    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    await worker.stop();

    expect(sampleList[0]).toEqual({
      symbol: "AAAUSDT",
      openInterest: 4321.5,
      exchangeTime: START_TIME - 700,
      receivedAt: START_TIME + 40,
      sourceAddress: "10.0.0.5",
    });
  });

  it("excludes the symbol and writes a warning on a Rejected response", async () => {
    const { client, worker, queue, sampleList, logLineList } = createWorkerFixture({
      weightBudgetPerAddress: 1200,
    });
    client.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.Rejected,
        httpStatus: 400,
        errorCode: -1121,
        errorText: "Invalid symbol.",
      }),
    );

    worker.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(queue.getSize()).toBe(2);
    expect(sampleList).toEqual([]);
    expect(logLineList).toHaveLength(1);
    expect(logLineList[0]).toMatchObject({
      level: 40,
      symbol: "AAAUSDT",
      httpStatus: 400,
      errorCode: -1121,
    });

    await vi.advanceTimersByTimeAsync(500);
    await worker.stop();

    expect(client.requestedSymbolList.slice(0, 4)).toEqual(["AAAUSDT", "BBBUSDT", "CCCUSDT", "BBBUSDT"]);
  });

  it("does nothing more on a Failed response", async () => {
    const { client, worker, queue, sampleList, logLineList } = createWorkerFixture({
      weightBudgetPerAddress: 1200,
    });
    client.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.Failed,
        httpStatus: null,
        errorText: "socket hang up",
      }),
    );

    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    await worker.stop();

    expect(sampleList).toEqual([]);
    expect(logLineList).toEqual([]);
    expect(queue.getSize()).toBe(3);
  });

  it("does not exclude the symbol and retries it next on a Rejected response with another code", async () => {
    const { client, worker, queue, sampleList, logLineList } = createWorkerFixture({
      weightBudgetPerAddress: 1200,
    });
    client.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.Rejected,
        httpStatus: 400,
        errorCode: -1102,
        errorText: "Mandatory parameter was not sent.",
      }),
    );

    worker.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(queue.getSize()).toBe(3);
    expect(sampleList).toEqual([]);
    expect(logLineList).toHaveLength(1);
    expect(logLineList[0]).toMatchObject({ level: 40, symbol: "AAAUSDT", httpStatus: 400, errorCode: -1102 });

    await vi.advanceTimersByTimeAsync(160);
    await worker.stop();

    expect(client.requestedSymbolList.slice(0, 4)).toEqual(["AAAUSDT", "AAAUSDT", "BBBUSDT", "CCCUSDT"]);
  });

  it("excludes the symbol only for the invalid symbol code", async () => {
    const { client, worker, queue } = createWorkerFixture({ weightBudgetPerAddress: 1200 });
    client.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.Rejected,
        httpStatus: 400,
        errorCode: INVALID_SYMBOL_ERROR_CODE,
      }),
    );

    worker.start();
    await vi.advanceTimersByTimeAsync(160);
    await worker.stop();

    expect(queue.getSize()).toBe(2);
    expect(client.requestedSymbolList.slice(0, 4)).toEqual(["AAAUSDT", "BBBUSDT", "CCCUSDT", "BBBUSDT"]);
  });

  it("retries a failed request with the next send", async () => {
    const { client, worker } = createWorkerFixture({ weightBudgetPerAddress: 1200 });
    client.enqueueResponse(
      createExchangeResponse({ outcome: ExchangeOutcomeEnum.Failed, httpStatus: null, errorText: "socket" }),
    );

    worker.start();
    await vi.advanceTimersByTimeAsync(160);
    await worker.stop();

    expect(client.requestedSymbolList.slice(0, 4)).toEqual(["AAAUSDT", "AAAUSDT", "BBBUSDT", "CCCUSDT"]);
  });

  it("retries a symbol whose request was not sent by the channel", async () => {
    const queue = createSymbolQueue();
    const logLineList: Record<string, unknown>[] = [];
    const channel = {
      sourceAddress: "10.0.0.5",
      isSendAllowed: () => true,
      getPausedUntil: () => null,
      send: () => Promise.resolve(null),
    };
    const worker = createAddressWorker({
      channel,
      queue,
      weightBudgetPerAddress: 1200,
      logger: createLogger(logLineList),
      onSample: () => undefined,
    });
    const takeNextSpy = vi.spyOn(queue, "takeNext");
    queue.replaceSymbolList(SYMBOL_LIST);

    worker.start();
    await vi.advanceTimersByTimeAsync(210);
    await worker.stop();

    const takenList = takeNextSpy.mock.results.map((result) => result.value as string | null);

    expect(takenList.slice(0, 5)).toEqual(["AAAUSDT", "AAAUSDT", "BBBUSDT", "BBBUSDT", "CCCUSDT"]);
  });

  it("sends at most two requests per circle for a symbol that always fails", async () => {
    const { client, worker } = createWorkerFixture({ weightBudgetPerAddress: 1200 });

    for (let i = 0; i < 40; i += 1) {
      client.enqueueReply((symbol) =>
        Promise.resolve(
          symbol === "AAAUSDT"
            ? createExchangeResponse({ outcome: ExchangeOutcomeEnum.Failed, httpStatus: null, errorText: "socket" })
            : createOpenInterestOkResponse(symbol),
        ),
      );
    }

    worker.start();
    await vi.advanceTimersByTimeAsync(700);
    await worker.stop();

    expect(client.requestedSymbolList.slice(0, 12)).toEqual([
      "AAAUSDT",
      "AAAUSDT",
      "BBBUSDT",
      "CCCUSDT",
      "AAAUSDT",
      "AAAUSDT",
      "BBBUSDT",
      "CCCUSDT",
      "AAAUSDT",
      "AAAUSDT",
      "BBBUSDT",
      "CCCUSDT",
    ]);
  });

  it("keeps 2100 sends in a minute when every tenth response is a failure", async () => {
    const { client, worker } = createWorkerFixture({ weightBudgetPerAddress: 2100 });
    let replyIndex = 0;

    for (let i = 0; i < 2300; i += 1) {
      client.enqueueReply((symbol) => {
        replyIndex += 1;

        return Promise.resolve(
          replyIndex % 10 === 0
            ? createExchangeResponse({ outcome: ExchangeOutcomeEnum.Failed, httpStatus: null, errorText: "socket" })
            : createOpenInterestOkResponse(symbol),
        );
      });
    }

    worker.start();
    await vi.advanceTimersByTimeAsync(60_000);
    await worker.stop();

    expect(Math.abs(client.requestedSymbolList.length - 2100)).toBeLessThanOrEqual(1);
  });

  it("stops sending at the in-flight limit while the client does not answer", async () => {
    const { client, worker } = createWorkerFixture({ weightBudgetPerAddress: 2100, maxInFlightCount: 64 });
    client.hangAll();

    worker.start();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(client.requestedSymbolList).toHaveLength(64);
    expect(client.getPendingCount()).toBe(64);

    client.releaseAll();
    await vi.advanceTimersByTimeAsync(1000);

    expect(client.requestedSymbolList.length).toBeGreaterThan(64);

    await worker.stop();
  });

  it("waits for requests in flight when stopping and sends nothing after it", async () => {
    const { client, worker, sampleList } = createWorkerFixture({ weightBudgetPerAddress: 1200 });
    client.hangAll();
    let isStopped = false;

    worker.start();
    await vi.advanceTimersByTimeAsync(100);

    const requestCountBeforeStop = client.requestedSymbolList.length;
    const stopPromise = worker.stop().then(() => {
      isStopped = true;
    });

    await vi.advanceTimersByTimeAsync(1000);

    expect(isStopped).toBe(false);
    expect(client.requestedSymbolList).toHaveLength(requestCountBeforeStop);

    client.releaseAll();
    await stopPromise;

    expect(isStopped).toBe(true);
    expect(sampleList).toHaveLength(requestCountBeforeStop);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(client.requestedSymbolList).toHaveLength(requestCountBeforeStop);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not wait longer than five seconds when stopping", async () => {
    const { client, worker } = createWorkerFixture({ weightBudgetPerAddress: 1200 });
    client.hangAll();
    let isStopped = false;

    worker.start();
    await vi.advanceTimersByTimeAsync(100);

    const stopPromise = worker.stop().then(() => {
      isStopped = true;
    });

    await vi.advanceTimersByTimeAsync(4999);

    expect(isStopped).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await stopPromise;

    expect(isStopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the loop running when the sample handler throws", async () => {
    const { client, worker, sampleList, logLineList } = createWorkerFixture({
      weightBudgetPerAddress: 1200,
      onSampleError: new Error("handler broke"),
    });

    worker.start();
    await vi.advanceTimersByTimeAsync(1000);
    await worker.stop();

    expect(client.requestedSymbolList.length).toBeGreaterThan(10);
    expect(sampleList.length).toBe(client.requestedSymbolList.length);
    expect(logLineList.length).toBe(client.requestedSymbolList.length);
    expect(logLineList[0]).toMatchObject({ level: 50, symbol: "AAAUSDT" });
  });
});

describe("createAddressWorker with symbols that the exchange keeps rejecting", () => {
  const REJECTED_CODE = -4000;
  const SYMBOL_COUNT = 60;
  const ROUND_MS = 2000;

  function createFailureSeriesFixture(badSymbolCount: number): FailureSeriesFixture {
    const symbolList = Array.from(
      { length: SYMBOL_COUNT },
      (_unused, index) => `SYM${String(index).padStart(2, "0")}USDT`,
    );
    const badSymbolSet = new Set(symbolList.slice(0, badSymbolCount));
    const requestCountBySymbol = new Map<string, number>();
    const baseClient = createFakeBinanceClient({ sourceAddress: "10.0.0.7" });
    const client: BinancePublicClient = {
      ...baseClient,
      fetchOpenInterest(symbol: string): Promise<ExchangeResponse<OpenInterestReading>> {
        requestCountBySymbol.set(symbol, (requestCountBySymbol.get(symbol) ?? 0) + 1);

        if (badSymbolSet.has(symbol)) {
          return Promise.resolve(
            createExchangeResponse<OpenInterestReading>({
              outcome: ExchangeOutcomeEnum.Rejected,
              httpStatus: 400,
              errorCode: REJECTED_CODE,
              errorText: "rejected",
            }),
          );
        }

        return Promise.resolve(createOpenInterestOkResponse(symbol));
      },
    };
    const limiter = createAddressLimiter({ sourceAddress: "10.0.0.7", weightPauseThreshold: 2000 });
    const events = createRecordedChannelEvents();
    const channel = createAddressChannel({ client, limiter, events, maxInFlightCount: 64 });
    const queue = createSymbolQueue();
    const worker = createAddressWorker({
      channel,
      queue,
      weightBudgetPerAddress: 2100,
      logger: createLogger([]),
      onSample: () => undefined,
    });

    queue.replaceSymbolList(symbolList);

    return { limiter, worker, events, requestCountBySymbol };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not pause the address for failures when 9 of 60 symbols in a row are rejected, and polls the others every round", async () => {
    const { limiter, worker, events, requestCountBySymbol } = createFailureSeriesFixture(9);

    worker.start();
    await vi.advanceTimersByTimeAsync(3 * ROUND_MS + 500);
    await worker.stop();

    expect(limiter.getPausedUntil()).toBeNull();
    expect(events.stateChangeList).toEqual([]);

    const goodRequestCountList = [...requestCountBySymbol.entries()]
      .filter(([symbol]) => Number(symbol.slice(3, 5)) >= 9)
      .map(([, requestCount]) => requestCount);

    expect(goodRequestCountList).toHaveLength(SYMBOL_COUNT - 9);
    expect(Math.min(...goodRequestCountList)).toBeGreaterThanOrEqual(3);
  });

  it("pauses the address for failures when every symbol is rejected", async () => {
    const { limiter, worker, events } = createFailureSeriesFixture(SYMBOL_COUNT);

    worker.start();
    await vi.advanceTimersByTimeAsync(ROUND_MS);
    await worker.stop();

    expect(limiter.getPausedUntil()).not.toBeNull();
    expect(events.stateChangeList[0]).toMatchObject({ reason: AddressPauseReasonEnum.FailureBackoff });
  });
});
