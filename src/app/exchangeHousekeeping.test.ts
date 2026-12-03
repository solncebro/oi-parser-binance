import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { createExchangeResponse } from "../polling/fakeBinanceClient.testHelper.js";
import { createSymbolQueue } from "../polling/symbolQueue.js";
import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import { createExchangeHousekeeping, reportClockDrift } from "./exchangeHousekeeping.js";
import type { ExchangeHousekeeping } from "./exchangeHousekeeping.types.js";
import { createScriptedExchange } from "./scriptedExchange.testHelper.js";
import type { ScriptedExchange } from "./scriptedExchange.testHelper.types.js";
import { ScriptedRequestKindEnum } from "./scriptedExchange.testHelper.types.js";
import {
  createGate,
  createStubAddressChannel,
  createStubAggregator,
  createStubHealthMonitor,
} from "./stubParts.testHelper.js";
import type { StubAddressChannel, StubAggregator, StubHealthMonitor } from "./stubParts.testHelper.types.js";
import type { MemoryLogger } from "../health/memoryLogger.testHelper.types.js";
import type { SymbolQueue } from "../polling/symbolQueue.types.js";

const SOURCE_ADDRESS = "10.0.0.1";
const SECOND_SOURCE_ADDRESS = "10.0.0.2";
const REFRESH_INTERVAL_MS = 10_000;

describe("exchange housekeeping", () => {
  let exchange: ScriptedExchange;
  let channel: StubAddressChannel;
  let queue: SymbolQueue;
  let aggregator: StubAggregator;
  let healthMonitor: StubHealthMonitor;
  let memoryLogger: MemoryLogger;
  let housekeeping: ExchangeHousekeeping;

  beforeEach(() => {
    vi.useFakeTimers();
    exchange = createScriptedExchange({ symbolList: ["BBBUSDT", "CCCUSDT"], pollStepListBySymbol: {} });
    channel = createStubAddressChannel({ client: exchange.createClient(SOURCE_ADDRESS) });
    queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT"]);
    aggregator = createStubAggregator();
    healthMonitor = createStubHealthMonitor();
    memoryLogger = createMemoryLogger();
    housekeeping = createExchangeHousekeeping({
      channelList: [channel],
      queue,
      aggregator,
      healthMonitor,
      logger: memoryLogger.logger,
      refreshIntervalMs: REFRESH_INTERVAL_MS,
    });
  });

  afterEach(() => {
    housekeeping.stop();
    vi.useRealTimers();
  });

  it("replaces the queue, forgets vanished symbols and logs the difference after a successful refresh", async () => {
    const isRefreshed = await housekeeping.refreshSymbolList();

    expect(isRefreshed).toBe(true);
    expect(queue.getSize()).toBe(2);
    expect([queue.takeNext(), queue.takeNext()].sort()).toEqual(["BBBUSDT", "CCCUSDT"]);
    expect(aggregator.forgottenSymbolList).toEqual(["AAAUSDT"]);

    const infoRecord = memoryLogger.recordList.find((record) => record.msg === "Symbol list refreshed");

    expect(infoRecord).toMatchObject({
      symbolCount: 2,
      addedSymbolList: ["CCCUSDT"],
      removedSymbolList: ["AAAUSDT"],
    });
  });

  it("keeps the previous list and warns when the exchange answers with a failure", async () => {
    exchange.symbolListReply = createExchangeResponse<string[]>({
      outcome: ExchangeOutcomeEnum.Failed,
      httpStatus: null,
      errorText: "boom",
    });

    const isRefreshed = await housekeeping.refreshSymbolList();

    expect(isRefreshed).toBe(false);
    expect(queue.getSize()).toBe(2);
    expect([queue.takeNext(), queue.takeNext()].sort()).toEqual(["AAAUSDT", "BBBUSDT"]);
    expect(aggregator.forgottenSymbolList).toEqual([]);
    expect(memoryLogger.recordList.some((record) => record.msg.startsWith("Symbol list refresh failed"))).toBe(true);
  });

  it("sends no request when no channel is open", async () => {
    channel.isOpen = false;

    const isRefreshed = await housekeeping.refreshSymbolList();

    housekeeping.start();
    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS * 3);

    expect(isRefreshed).toBe(false);
    expect(channel.sendCount).toBe(0);
    expect(exchange.requestRecordList).toEqual([]);
  });

  it("uses the first open channel", async () => {
    const secondExchange = createScriptedExchange({ symbolList: ["ZZZUSDT"], pollStepListBySymbol: {} });
    const secondChannel = createStubAddressChannel({ client: secondExchange.createClient("10.0.0.2") });
    const twoChannelHousekeeping = createExchangeHousekeeping({
      channelList: [channel, secondChannel],
      queue,
      aggregator,
      healthMonitor,
      logger: memoryLogger.logger,
      refreshIntervalMs: REFRESH_INTERVAL_MS,
    });

    channel.isOpen = false;

    await twoChannelHousekeeping.refreshSymbolList();

    expect(exchange.requestRecordList).toEqual([]);
    expect(secondExchange.countRequestList("10.0.0.2", ScriptedRequestKindEnum.SymbolList)).toBe(1);
    expect(queue.getSize()).toBe(1);
  });

  it("reports the clock drift of the exchange time request made in a pass", async () => {
    exchange.serverTimeReplyBySourceAddress.set(
      SOURCE_ADDRESS,
      createExchangeResponse<number>({ value: 10_000, sentAt: 9000, receivedAt: 9400 }),
    );

    housekeeping.start();
    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);

    expect(healthMonitor.clockDriftList).toEqual([{ driftMs: 800, uncertaintyMs: 200 }]);
    expect(exchange.countRequestList(SOURCE_ADDRESS, ScriptedRequestKindEnum.SymbolList)).toBe(1);
    expect(exchange.countRequestList(SOURCE_ADDRESS, ScriptedRequestKindEnum.ServerTime)).toBe(1);
  });

  it("computes the drift as server time minus the middle of the request, rounded", () => {
    reportClockDrift(createExchangeResponse<number>({ value: 1501, sentAt: 1000, receivedAt: 1001 }), healthMonitor);
    reportClockDrift(createExchangeResponse<number>({ value: 5000, sentAt: 6000, receivedAt: 6400 }), healthMonitor);

    expect(healthMonitor.clockDriftList).toEqual([
      { driftMs: 501, uncertaintyMs: 1 },
      { driftMs: -1200, uncertaintyMs: 200 },
    ]);
  });

  it("reports the half of a slow request as the uncertainty of the drift", () => {
    const sentAt = 1_000_000;

    reportClockDrift(
      createExchangeResponse<number>({ value: sentAt + 1310, sentAt, receivedAt: sentAt + 1348 }),
      healthMonitor,
    );

    expect(healthMonitor.clockDriftList).toEqual([{ driftMs: 636, uncertaintyMs: 674 }]);
  });

  it("reports a small uncertainty for a fast request", () => {
    const sentAt = 1_000_000;

    reportClockDrift(
      createExchangeResponse<number>({ value: sentAt + 40, sentAt, receivedAt: sentAt + 80 }),
      healthMonitor,
    );

    expect(healthMonitor.clockDriftList).toEqual([{ driftMs: 0, uncertaintyMs: 40 }]);
  });

  it("reports no drift for an answer that is not Ok", () => {
    reportClockDrift(
      createExchangeResponse<number>({ outcome: ExchangeOutcomeEnum.Failed, value: null }),
      healthMonitor,
    );

    expect(healthMonitor.clockDriftList).toEqual([]);
  });

  it("keeps running the next passes after a pass throws", async () => {
    channel.failure = new Error("channel exploded");
    housekeeping.start();

    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);

    channel.failure = null;

    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);

    expect(memoryLogger.recordList.some((record) => record.msg === "Exchange housekeeping pass failed")).toBe(true);
    expect(queue.getSize()).toBe(2);
    expect(exchange.countRequestList(SOURCE_ADDRESS, ScriptedRequestKindEnum.SymbolList)).toBe(1);
    expect(aggregator.forgottenSymbolList).toEqual(["AAAUSDT"]);
  });

  it("stops the timer on stop", async () => {
    housekeeping.start();
    housekeeping.stop();

    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS * 3);

    expect(vi.getTimerCount()).toBe(0);
    expect(exchange.requestRecordList).toEqual([]);
  });

  describe("with two channels", () => {
    let secondChannel: StubAddressChannel;
    let twoChannelHousekeeping: ExchangeHousekeeping;

    function listSymbolListRequestAddress(): string[] {
      return exchange.requestRecordList
        .filter((record) => record.kind === ScriptedRequestKindEnum.SymbolList)
        .map((record) => record.sourceAddress);
    }

    function failSymbolList(sourceAddress: string): void {
      exchange.symbolListReplyBySourceAddress.set(
        sourceAddress,
        createExchangeResponse<string[]>({
          outcome: ExchangeOutcomeEnum.Failed,
          httpStatus: null,
          value: null,
          errorText: "boom",
        }),
      );
    }

    beforeEach(() => {
      secondChannel = createStubAddressChannel({ client: exchange.createClient(SECOND_SOURCE_ADDRESS) });
      twoChannelHousekeeping = createExchangeHousekeeping({
        channelList: [channel, secondChannel],
        queue,
        aggregator,
        healthMonitor,
        logger: memoryLogger.logger,
        refreshIntervalMs: REFRESH_INTERVAL_MS,
      });
    });

    afterEach(() => {
      twoChannelHousekeeping.stop();
    });

    it("tries the next channel when the first one fails the symbol list, and starts the next pass from another channel", async () => {
      failSymbolList(SOURCE_ADDRESS);

      expect(await twoChannelHousekeeping.refreshSymbolList()).toBe(true);
      expect(queue.getSize()).toBe(2);
      expect(aggregator.forgottenSymbolList).toEqual(["AAAUSDT"]);

      expect(await twoChannelHousekeeping.refreshSymbolList()).toBe(true);
      expect(await twoChannelHousekeeping.refreshSymbolList()).toBe(true);

      expect(listSymbolListRequestAddress()).toEqual([
        SOURCE_ADDRESS,
        SECOND_SOURCE_ADDRESS,
        SECOND_SOURCE_ADDRESS,
        SOURCE_ADDRESS,
        SECOND_SOURCE_ADDRESS,
      ]);
    });

    it("asks the exchange time through the channel that gave the successful symbol list", async () => {
      failSymbolList(SOURCE_ADDRESS);
      twoChannelHousekeeping.start();

      await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);

      expect(exchange.countRequestList(SOURCE_ADDRESS, ScriptedRequestKindEnum.ServerTime)).toBe(0);
      expect(exchange.countRequestList(SECOND_SOURCE_ADDRESS, ScriptedRequestKindEnum.ServerTime)).toBe(1);
    });

    it("keeps the previous list and warns when every open channel fails the symbol list", async () => {
      failSymbolList(SOURCE_ADDRESS);
      failSymbolList(SECOND_SOURCE_ADDRESS);

      expect(await twoChannelHousekeeping.refreshSymbolList()).toBe(false);
      expect(queue.getSize()).toBe(2);
      expect([queue.takeNext(), queue.takeNext()].sort()).toEqual(["AAAUSDT", "BBBUSDT"]);
      expect(aggregator.forgottenSymbolList).toEqual([]);
      expect(listSymbolListRequestAddress()).toEqual([SOURCE_ADDRESS, SECOND_SOURCE_ADDRESS]);
      expect(
        memoryLogger.recordList.some(
          (record) => record.level === 40 && record.msg.startsWith("Symbol list refresh failed on every open channel"),
        ),
      ).toBe(true);
    });
  });

  it("sends no further request in a pass that was running when the housekeeping was stopped", async () => {
    const gate = createGate();

    exchange.symbolListGate = gate.promise;
    housekeeping.start();

    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);

    expect(exchange.countRequestList(SOURCE_ADDRESS, ScriptedRequestKindEnum.SymbolList)).toBe(1);

    housekeeping.stop();
    gate.open();
    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS * 3);

    expect(exchange.countRequestList(SOURCE_ADDRESS, ScriptedRequestKindEnum.ServerTime)).toBe(0);
    expect(exchange.requestRecordList).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
