import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_SOCKET_COUNT } from "../binance/httpsTransport.js";
import { createKlineWriter } from "../database/klineWriter.js";
import { createExchangeResponse } from "../polling/fakeBinanceClient.testHelper.js";
import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import { createAppHarness, waitUntil } from "./appHarness.testHelper.js";
import type { AppHarness } from "./appHarness.testHelper.types.js";
import { ReportedStartError } from "./reportedStartError.js";
import { buildPollStepList, createScriptedExchange } from "./scriptedExchange.testHelper.js";
import { ScriptedRequestKindEnum } from "./scriptedExchange.testHelper.types.js";
import type { ScriptedExchange, ScriptedPollStep } from "./scriptedExchange.testHelper.types.js";
import { AddressPauseReasonEnum } from "../shared/oiParser.types.js";
import { createFakeAddressPauseStore, createFakeKlineWriter, createGate } from "./stubParts.testHelper.js";
import type { FakeAddressPauseStore, FakeKlineWriter, Gate } from "./stubParts.testHelper.types.js";

vi.mock("../database/klineWriter.js", () => ({ createKlineWriter: vi.fn() }));

const ADDRESS_A = "10.2.0.1";
const ADDRESS_B = "10.2.0.2";
const SYMBOL_LIST = ["AAAUSDT", "BBBUSDT"];
async function flushMacrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

const INTERRUPTED_MESSAGE = "Application start interrupted by stop request";

describe("oi parser app: stop requested while the start is still running", () => {
  let writer: FakeKlineWriter;
  let pauseStore: FakeAddressPauseStore;
  let exchange: ScriptedExchange;
  let harness: AppHarness;

  function hasInterruptedRecord(): boolean {
    return harness.memoryLogger.recordList.some((record) => record.msg === INTERRUPTED_MESSAGE);
  }

  function expectEverythingClosed(expectedPauseStoreCloseCount = 1): void {
    expect(vi.getTimerCount()).toBe(0);
    expect(writer.closeCallCount).toBe(1);
    expect(pauseStore.closeCallCount).toBe(expectedPauseStoreCloseCount);
    expect([...exchange.destroyedAddressList].sort()).toEqual([...harness.createdClientAddressList].sort());
    expect(hasInterruptedRecord()).toBe(true);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    writer = createFakeKlineWriter();
    vi.mocked(createKlineWriter).mockReturnValue(writer);
    pauseStore = createFakeAddressPauseStore();
    exchange = createScriptedExchange({ symbolList: SYMBOL_LIST, pollStepListBySymbol: {} });
    harness = createAppHarness({
      databaseUrl: "postgres://oi_test:oi_test@127.0.0.1:1/oi_test",
      createAddressPauseStore: () => pauseStore,
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });
  });

  afterEach(async () => {
    await harness.dispose();
    vi.useRealTimers();
  });

  it("builds nothing when the stop comes during the database check that then succeeds", async () => {
    const gate = createGate();

    writer.verifyGate = gate.promise;

    const startPromise = harness.app.start();
    const stopPromise = harness.app.stop();

    await flushMacrotasks();

    expect(writer.closeCallCount).toBe(0);

    gate.open();

    await expect(startPromise).resolves.toBeUndefined();
    await stopPromise;

    expect(harness.createdClientAddressList).toEqual([]);
    expect(exchange.requestRecordList).toEqual([]);
    expect(pauseStore.verifyCallCount).toBe(0);
    expectEverythingClosed(0);
  });

  it("closes everything and sends no further request when the stop comes during a probe request", async () => {
    const gate = createGate();

    exchange.serverTimeGate = gate.promise;

    const startPromise = harness.app.start();

    await vi.waitFor(() => {
      expect(exchange.countRequestList(null, ScriptedRequestKindEnum.ServerTime)).toBe(1);
    });

    const stopPromise = harness.app.stop();

    await flushMacrotasks();

    expect(writer.closeCallCount).toBe(0);
    expect(exchange.destroyedAddressList).toEqual([]);

    gate.open();

    await expect(startPromise).resolves.toBeUndefined();
    await stopPromise;

    expect(exchange.requestRecordList).toHaveLength(1);
    expect(harness.createdClientAddressList).toEqual([ADDRESS_A, ADDRESS_B]);
    expectEverythingClosed();
  });

  it("closes everything and starts no worker when the stop comes while waiting for the symbol list", async () => {
    exchange.symbolListReply = createExchangeResponse<string[]>({
      outcome: ExchangeOutcomeEnum.Failed,
      httpStatus: null,
      value: null,
      errorText: "unavailable",
    });

    const startPromise = harness.app.start();

    await vi.waitFor(() => {
      expect(exchange.countRequestList(null, ScriptedRequestKindEnum.SymbolList)).toBe(2);
    });

    const stopPromise = harness.app.stop();

    await expect(startPromise).resolves.toBeUndefined();
    await stopPromise;

    expect(exchange.countRequestList(null, ScriptedRequestKindEnum.SymbolList)).toBe(2);
    expect(exchange.countRequestList(null, ScriptedRequestKindEnum.OpenInterest)).toBe(0);
    expectEverythingClosed();
  });

  it("closes everything when the stop comes during a symbol list request that then succeeds", async () => {
    const gate = createGate();

    exchange.symbolListGate = gate.promise;

    const startPromise = harness.app.start();

    await vi.waitFor(() => {
      expect(exchange.countRequestList(null, ScriptedRequestKindEnum.SymbolList)).toBe(1);
    });

    const stopPromise = harness.app.stop();

    gate.open();

    await expect(startPromise).resolves.toBeUndefined();
    await stopPromise;

    expect(exchange.countRequestList(null, ScriptedRequestKindEnum.SymbolList)).toBe(1);
    expect(exchange.countRequestList(null, ScriptedRequestKindEnum.OpenInterest)).toBe(0);
    expectEverythingClosed();
  });

  it("closes the pause store and builds nothing when the stop comes during the pause store schema check", async () => {
    const gate = createGate();

    pauseStore.verifyGate = gate.promise;

    const startPromise = harness.app.start();

    await vi.waitFor(() => {
      expect(pauseStore.verifyCallCount).toBe(1);
    });

    const stopPromise = harness.app.stop();

    await flushMacrotasks();

    expect(pauseStore.closeCallCount).toBe(0);

    gate.open();

    await expect(startPromise).resolves.toBeUndefined();
    await stopPromise;

    expect(pauseStore.closeCallCount).toBe(1);
    expect(pauseStore.loadNowList).toEqual([]);
    expect(harness.createdClientAddressList).toEqual([]);
    expect(exchange.requestRecordList).toEqual([]);
    expectEverythingClosed();
  });

  it("closes the pause store, builds no part and sends no request when the stop comes while saved pauses are read", async () => {
    const gate = createGate();

    pauseStore.loadGate = gate.promise;

    const startPromise = harness.app.start();

    await vi.waitFor(() => {
      expect(pauseStore.loadNowList).toHaveLength(1);
    });

    const stopPromise = harness.app.stop();

    await flushMacrotasks();

    expect(pauseStore.closeCallCount).toBe(0);

    gate.open();

    await expect(startPromise).resolves.toBeUndefined();
    await stopPromise;

    expect(pauseStore.closeCallCount).toBe(1);
    expect(harness.createdClientAddressList).toEqual([]);
    expect(exchange.requestRecordList).toEqual([]);
    expectEverythingClosed();
  });
});

describe("oi parser app: saved pauses at the start", () => {
  const PAUSE_WAIT_MS = 10_000;
  let pauseStore: FakeAddressPauseStore;
  let exchange: ScriptedExchange;
  let harness: AppHarness;

  beforeEach(() => {
    vi.mocked(createKlineWriter).mockReturnValue(createFakeKlineWriter());
    pauseStore = createFakeAddressPauseStore();
    exchange = createScriptedExchange({
      symbolList: SYMBOL_LIST,
      pollStepListBySymbol: {
        AAAUSDT: buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] }),
        BBBUSDT: buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] }),
      },
    });
    harness = createAppHarness({
      databaseUrl: "postgres://oi_test:oi_test@127.0.0.1:1/oi_test",
      createAddressPauseStore: () => pauseStore,
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });
  });

  afterEach(async () => {
    await harness.dispose();
  });

  it("sends no request at all from an address with a saved pause, works on the other and raises one alert", async () => {
    pauseStore.storedPauseList = [
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: Date.now() + 600_000 },
    ];

    await harness.app.start();
    await waitUntil({
      isReady: () => exchange.getPollCount("AAAUSDT") >= 2 && exchange.getPollCount("BBBUSDT") >= 2,
      timeoutMs: PAUSE_WAIT_MS,
      description: "polls of both symbols through the open address",
    });

    expect(exchange.requestRecordList.filter((record) => record.sourceAddress === ADDRESS_A)).toEqual([]);
    expect(exchange.countRequestList(ADDRESS_B, ScriptedRequestKindEnum.ServerTime)).toBe(1);
    expect(exchange.countRequestList(ADDRESS_B, ScriptedRequestKindEnum.SymbolList)).toBe(1);
    expect(harness.alertTextList.filter((text) => text.includes("restored after restart"))).toHaveLength(1);
    expect(harness.alertTextList.find((text) => text.includes("restored after restart"))).toContain(
      `Address ${ADDRESS_A} paused: banned`,
    );
    expect(pauseStore.savedPauseList).toEqual([]);
    expect(pauseStore.loadNowList).toHaveLength(1);
  });

  it("ignores a saved pause of an address that is not on this machine's interfaces", async () => {
    pauseStore.storedPauseList = [
      { sourceAddress: "10.9.9.9", reason: AddressPauseReasonEnum.Banned, pausedUntil: Date.now() + 600_000 },
    ];

    await harness.app.start();
    await waitUntil({
      isReady: () => exchange.countRequestList(ADDRESS_A, ScriptedRequestKindEnum.ServerTime) === 1,
      timeoutMs: PAUSE_WAIT_MS,
      description: "the probe request from the first address",
    });

    expect(harness.alertTextList.some((text) => text.includes("restored after restart"))).toBe(false);
  });
});

describe("oi parser app: database that is not ready at the start", () => {
  const RETRY_MS = 10;
  const ALERT_AFTER_MS = 30;
  let writer: FakeKlineWriter;
  let pauseStore: FakeAddressPauseStore;
  let exchange: ScriptedExchange;
  let harness: AppHarness;

  function hasAlertAbout(text: string): boolean {
    return harness.alertTextList.some((alertText) => alertText.includes(text));
  }

  function countNotReadyRecordList(): number {
    return harness.memoryLogger.recordList.filter((record) => record.msg === "database not ready at start").length;
  }

  beforeEach(() => {
    writer = createFakeKlineWriter();
    vi.mocked(createKlineWriter).mockReturnValue(writer);
    pauseStore = createFakeAddressPauseStore();
    exchange = createScriptedExchange({
      symbolList: SYMBOL_LIST,
      pollStepListBySymbol: {
        AAAUSDT: buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] }),
        BBBUSDT: buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] }),
      },
    });
    harness = createAppHarness({
      databaseUrl: "postgres://oi_test:oi_test@127.0.0.1:1/oi_test",
      createAddressPauseStore: () => pauseStore,
      databaseRetryMs: RETRY_MS,
      databaseNotReadyAlertAfterMs: ALERT_AFTER_MS,
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });
  });

  afterEach(async () => {
    await harness.dispose();
  });

  it("keeps waiting without a request to the exchange, raises the alert once, and stops on request", async () => {
    writer.verifyFailure = new Error("Table open_interest_history_1m is missing: run migrations");

    let isStartSettled = false;
    const startPromise = harness.app.start().finally(() => {
      isStartSettled = true;
    });

    await vi.waitFor(() => {
      expect(writer.verifyCallCount).toBeGreaterThanOrEqual(4);
      expect(countNotReadyRecordList()).toBeGreaterThanOrEqual(4);
    });

    expect(isStartSettled).toBe(false);
    expect(hasAlertAbout("Database is not ready at start")).toBe(true);
    expect(harness.alertTextList.filter((text) => text.includes("Database is not ready at start"))).toHaveLength(1);
    expect(exchange.requestRecordList).toEqual([]);
    expect(harness.createdClientAddressList).toEqual([]);
    expect(pauseStore.verifyCallCount).toBe(0);

    const stopPromise = harness.app.stop();

    await expect(startPromise).resolves.toBeUndefined();
    await stopPromise;

    expect(isStartSettled).toBe(true);
    expect(exchange.requestRecordList).toEqual([]);
    expect(writer.closeCallCount).toBe(1);
    expect(harness.memoryLogger.recordList.some((record) => record.msg === INTERRUPTED_MESSAGE)).toBe(true);
  });

  it("waits again when the saved pauses cannot be read, hides the connection string, and goes on when they can", async () => {
    pauseStore.loadFailure = new Error("connection to postgres://oi_user:top-secret@db.local:5432/oi lost");

    const startPromise = harness.app.start();

    await vi.waitFor(() => {
      expect(pauseStore.loadNowList.length).toBeGreaterThanOrEqual(3);
    });

    expect(exchange.requestRecordList).toEqual([]);
    expect(harness.createdClientAddressList).toEqual([]);
    expect(JSON.stringify(harness.memoryLogger.recordList)).not.toContain("top-secret");
    expect(harness.alertTextList.join("\n")).not.toContain("top-secret");
    expect(hasAlertAbout("postgres://***")).toBe(true);

    pauseStore.loadFailure = null;

    await startPromise;

    expect(harness.createdClientAddressList).toEqual([ADDRESS_A, ADDRESS_B]);
    expect(exchange.countRequestList(ADDRESS_A, ScriptedRequestKindEnum.ServerTime)).toBe(1);
    expect(hasAlertAbout("Started:")).toBe(true);
  });

  it("continues the start to the end as soon as the database becomes ready", async () => {
    writer.verifyFailure = new Error("Table open_interest_history_1m is missing");

    const startPromise = harness.app.start();

    await vi.waitFor(() => {
      expect(writer.verifyCallCount).toBeGreaterThanOrEqual(2);
    });

    expect(exchange.requestRecordList).toEqual([]);

    writer.verifyFailure = null;

    await startPromise;
    await waitUntil({
      isReady: () => exchange.getPollCount("AAAUSDT") >= 1 && exchange.getPollCount("BBBUSDT") >= 1,
      timeoutMs: 10_000,
      description: "the first polls after the late database readiness",
    });

    expect(pauseStore.loadNowList).toHaveLength(1);
    expect(hasAlertAbout("Started:")).toBe(true);
  });
});

describe("oi parser app: the alert about a database that is not ready waits for a long outage", () => {
  const SECOND_MS = 1000;
  const NOT_READY_ALERT_TEXT = "Database is not ready at start";
  const APP_WARN_MESSAGE = "Database is not ready, waiting";
  let writer: FakeKlineWriter;
  let harness: AppHarness;

  function hasNotReadyAlert(): boolean {
    return harness.alertTextList.some((text) => text.includes(NOT_READY_ALERT_TEXT));
  }

  function countAppWarnRecordList(): number {
    return harness.memoryLogger.recordList.filter((record) => record.msg === APP_WARN_MESSAGE && record.level === 40)
      .length;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    writer = createFakeKlineWriter();
    writer.verifyFailure = new Error("connection refused");
    vi.mocked(createKlineWriter).mockReturnValue(writer);
    harness = createAppHarness({
      databaseUrl: "postgres://oi_test:oi_test@127.0.0.1:1/oi_test",
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      exchange: createScriptedExchange({ symbolList: SYMBOL_LIST, pollStepListBySymbol: {} }),
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: [ADDRESS_A],
    });
  });

  afterEach(async () => {
    await harness.dispose();
    vi.useRealTimers();
  });

  it("raises no alert when the database appears after ten seconds", async () => {
    const startPromise = harness.app.start();

    await vi.advanceTimersByTimeAsync(10 * SECOND_MS);

    writer.verifyFailure = null;

    await vi.advanceTimersByTimeAsync(5 * SECOND_MS);
    await startPromise;

    expect(writer.verifyCallCount).toBeGreaterThanOrEqual(3);
    expect(hasNotReadyAlert()).toBe(false);
  });

  it("raises the alert only after thirty seconds of an outage", async () => {
    const startPromise = harness.app.start();

    await vi.advanceTimersByTimeAsync(25 * SECOND_MS);

    expect(hasNotReadyAlert()).toBe(false);

    await vi.advanceTimersByTimeAsync(15 * SECOND_MS);

    expect(hasNotReadyAlert()).toBe(true);

    const stopPromise = harness.app.stop();

    await vi.advanceTimersByTimeAsync(0);
    await startPromise;
    await stopPromise;
  });

  it("writes at most four warnings in three minutes of an outage and the other attempts at the debug level", async () => {
    const startPromise = harness.app.start();

    await vi.advanceTimersByTimeAsync(180 * SECOND_MS);

    expect(countAppWarnRecordList()).toBeGreaterThanOrEqual(3);
    expect(countAppWarnRecordList()).toBeLessThanOrEqual(4);
    expect(
      harness.memoryLogger.recordList.filter(
        (record) => record.msg === "Database is still not ready, waiting" && record.level === 20,
      ).length,
    ).toBeGreaterThanOrEqual(30);

    const stopPromise = harness.app.stop();

    await vi.advanceTimersByTimeAsync(0);
    await startPromise;
    await stopPromise;
  });
});

describe("oi parser app: no source address on the machine", () => {
  it("raises exactly one alert and rejects the start with the error that is already reported", async () => {
    vi.mocked(createKlineWriter).mockReturnValue(createFakeKlineWriter());

    const harness = createAppHarness({
      databaseUrl: "postgres://oi_test:oi_test@127.0.0.1:1/oi_test",
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      exchange: createScriptedExchange({ symbolList: SYMBOL_LIST, pollStepListBySymbol: {} }),
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: ["192.168.0.5"],
    });

    await expect(harness.app.start()).rejects.toBeInstanceOf(ReportedStartError);

    expect(harness.alertTextList).toHaveLength(1);
    expect(harness.alertTextList[0]).toContain("No source address");

    await harness.dispose();
  });
});

describe("oi parser app: report of a fatal error", () => {
  let writer: FakeKlineWriter;
  let gate: Gate;
  let harness: AppHarness;
  const attemptedTextList: string[] = [];

  beforeEach(() => {
    attemptedTextList.length = 0;
    writer = createFakeKlineWriter();
    gate = createGate();
    writer.verifyGate = gate.promise;
    vi.mocked(createKlineWriter).mockReturnValue(writer);
    harness = createAppHarness({
      databaseUrl: "postgres://oi_test:oi_test@127.0.0.1:1/oi_test",
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      exchange: createScriptedExchange({ symbolList: SYMBOL_LIST, pollStepListBySymbol: {} }),
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: [ADDRESS_A],
      alertTransport: {
        sendText: (text) => {
          attemptedTextList.push(text);

          return Promise.reject(new Error("telegram is down"));
        },
      },
    });
  });

  afterEach(async () => {
    await harness.dispose();
  });

  it("does nothing and does not throw before the start has created anything", async () => {
    await expect(harness.app.reportFatalError(new Error("early"))).resolves.toBeUndefined();

    expect(attemptedTextList).toEqual([]);
  });

  it("logs the fatal record, tries to send the alert and resolves even when the sending fails", async () => {
    const startPromise = harness.app.start();

    await flushMacrotasks();
    await expect(harness.app.reportFatalError(new Error("boom"))).resolves.toBeUndefined();

    expect(harness.memoryLogger.recordList.some((record) => record.msg === "fatal error" && record.level === 60)).toBe(
      true,
    );
    expect(attemptedTextList.some((text) => text.includes("Fatal error: boom"))).toBe(true);

    const stopPromise = harness.app.stop();

    gate.open();
    await startPromise;
    await stopPromise;
  });

  it("resolves even when the health monitor itself fails while reporting", async () => {
    const startPromise = harness.app.start();

    await flushMacrotasks();
    await expect(
      harness.app.reportFatalError({
        toString: () => {
          throw new Error("text of the error cannot be built");
        },
      }),
    ).resolves.toBeUndefined();

    expect(harness.memoryLogger.recordList.some((record) => record.msg === "Reporting the fatal error failed")).toBe(
      true,
    );

    const stopPromise = harness.app.stop();

    gate.open();
    await startPromise;
    await stopPromise;
  });
});

describe("oi parser app: limit of requests in flight", () => {
  const SYMBOL_COUNT = MAX_SOCKET_COUNT + 72;
  const RESPONSE_DELAY_MS = 4000;
  const SATURATION_WAIT_MS = 10_000;
  const SETTLE_WAIT_MS = 500;
  const TEST_TIMEOUT_MS = 30_000;
  let harness: AppHarness;
  let exchange: ScriptedExchange;

  beforeEach(() => {
    vi.mocked(createKlineWriter).mockReturnValue(createFakeKlineWriter());

    const symbolList = Array.from({ length: SYMBOL_COUNT }, (_unused, index) => `SYM${String(index)}USDT`);
    const pollStepListBySymbol: Record<string, ScriptedPollStep[]> = {};

    for (const symbol of symbolList) {
      pollStepListBySymbol[symbol] = buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] });
    }

    exchange = createScriptedExchange({ symbolList, pollStepListBySymbol });
    exchange.responseDelayMs = RESPONSE_DELAY_MS;
    harness = createAppHarness({
      databaseUrl: "postgres://oi_test:oi_test@127.0.0.1:1/oi_test",
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      exchange,
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: [ADDRESS_A],
    });
  });

  afterEach(async () => {
    await harness.dispose();
  });

  it(
    "keeps no more requests in flight on one address than the exchange client can carry",
    async () => {
      await harness.app.start();
      await waitUntil({
        isReady: () => exchange.maxInFlightOpenInterestCount >= MAX_SOCKET_COUNT,
        timeoutMs: SATURATION_WAIT_MS,
        description: "the in-flight requests to reach the limit",
      });
      await new Promise<void>((resolve) => setTimeout(resolve, SETTLE_WAIT_MS));

      expect(exchange.maxInFlightOpenInterestCount).toBe(MAX_SOCKET_COUNT);
    },
    TEST_TIMEOUT_MS,
  );
});
