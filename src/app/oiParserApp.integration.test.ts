import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createAddressPauseStore } from "../database/addressPauseStore.js";
import type { AddressPauseRow } from "../database/addressPauseStore.types.js";
import { MIGRATIONS_DIR, runDbmate, startPostgresContainer } from "../database/postgresContainer.testHelper.js";
import type { KlineRow, StartedPostgres } from "../database/postgresContainer.types.js";
import { AddressPauseReasonEnum, ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { OpenInterestReading } from "../shared/oiParser.types.js";
import type { ExchangeResponse } from "../shared/oiParser.types.js";
import { createExchangeResponse } from "../polling/fakeBinanceClient.testHelper.js";
import { computeExpectedKlineList, createAppHarness, waitUntil } from "./appHarness.testHelper.js";
import { createDestroyAwareExchange } from "./destroyAwareExchange.testHelper.js";
import { DestroyReplyEnum } from "./destroyAwareExchange.testHelper.types.js";
import type { DestroyAwareExchange } from "./destroyAwareExchange.testHelper.types.js";
import type { AppHarness, CreateAppHarnessArgs, ExpectedKline } from "./appHarness.testHelper.types.js";
import { buildPollStepList, createScriptedExchange } from "./scriptedExchange.testHelper.js";
import { ScriptedRequestKindEnum } from "./scriptedExchange.testHelper.types.js";
import type { ScriptedExchange, ScriptedPollStep } from "./scriptedExchange.testHelper.types.js";
import type { FirstRunWithTwoBans } from "./oiParserApp.integration.testHelper.types.js";

const BASE_TIME = 1_795_850_100_000;
const MINUTE_MS = 60_000;
const ADDRESS_A = "10.1.0.1";
const ADDRESS_B = "10.1.0.2";
const FLUSH_WAIT_MS = 400;
const LATE_RESPONSE_DELAY_MS = 300;
const POLL_WAIT_MS = 15_000;
const SUMMARY_WAIT_MS = 75_000;
const MAIN_STEP_COUNT = 12;
const SYMBOL_WITH_CHINESE_NAME = "币安人生USDT";
const LONG_BAN_MS = 300_000;
const UNKNOWN_BAN_PERSIST_MS = 259_200_000;
const PERSIST_TOLERANCE_MS = 10_000;
const IN_FLIGHT_DELAY_MS = 500;
const DATABASE_RETRY_TEST_MS = 100;
const DATABASE_ALERT_AFTER_TEST_MS = 50;
const PAUSE_SAVE_RETRY_WAIT_MS = 40_000;
const SHORT_BAN_MS = 120_000;
const VERY_LONG_BAN_MS = 600_000;
const FIRST_REPLY_DELAY_MS = 100;
const SECOND_REPLY_DELAY_MS = 400;
const RATE_LIMIT_MS = 10_000;
const RESTORED_PAUSE_LENGTH_MS = 3000;
const HOUSEKEEPING_INTERVAL_MS = 200;
const STOP_TEST_TIMEOUT_MS = 60_000;

const OPEN_INTEREST_LIST_BY_SYMBOL: Record<string, number[]> = {
  [SYMBOL_WITH_CHINESE_NAME]: [100, 105, 98, 110, 90, 95, 102, 120, 99, 101, 130, 80],
  AAAUSDT: [50, 51, 49, 60, 55, 58, 70, 65, 72, 80, 79, 81],
  BBBUSDT: [1000, 990, 1010, 900, 950, 920, 800, 850, 780, 700, 720, 710],
};

function buildDatabaseUrl(databaseUrl: string, databaseName: string): string {
  const url = new URL(databaseUrl);
  url.pathname = `/${databaseName}`;

  return url.toString();
}

function compareKline(first: ExpectedKline, second: ExpectedKline): number {
  const firstKey = `${first.symbol}|${String(first.time).padStart(16, "0")}`;
  const secondKey = `${second.symbol}|${String(second.time).padStart(16, "0")}`;

  if (firstKey === secondKey) {
    return 0;
  }

  return firstKey < secondKey ? -1 : 1;
}

function createMainExchange(): ScriptedExchange {
  const pollStepListBySymbol: Record<string, ScriptedPollStep[]> = {};

  for (const [symbol, openInterestList] of Object.entries(OPEN_INTEREST_LIST_BY_SYMBOL)) {
    pollStepListBySymbol[symbol] = buildPollStepList({ baseTime: BASE_TIME, openInterestList });
  }

  return createScriptedExchange({ symbolList: Object.keys(OPEN_INTEREST_LIST_BY_SYMBOL), pollStepListBySymbol });
}

function createSingleSymbolExchange(symbol: string, stepList: ScriptedPollStep[]): ScriptedExchange {
  return createScriptedExchange({ symbolList: [symbol], pollStepListBySymbol: { [symbol]: stepList } });
}

function createStep(minuteOffset: number, secondOffset: number, openInterest: number): ScriptedPollStep {
  return { exchangeTime: BASE_TIME + minuteOffset * MINUTE_MS + secondOffset * 1000, openInterest };
}

describe("oi parser app on a real PostgreSQL", () => {
  let postgresInstance: StartedPostgres;
  let reader: postgres.Sql;
  const harnessList: AppHarness[] = [];

  function startHarness(args: Omit<CreateAppHarnessArgs, "databaseUrl">): AppHarness {
    const harness = createAppHarness({ databaseUrl: postgresInstance.databaseUrl, ...args });

    harnessList.push(harness);

    return harness;
  }

  async function readRowList(): Promise<KlineRow[]> {
    return reader<KlineRow[]>`
      SELECT exchange, symbol, "interval", "time"::text AS "time", "open", high, low, "close",
        open_usd AS "openUsd", high_usd AS "highUsd", low_usd AS "lowUsd", close_usd AS "closeUsd"
      FROM open_interest_history
      ORDER BY symbol, "time"
    `;
  }

  async function readKlineList(): Promise<ExpectedKline[]> {
    const rowList = await readRowList();

    expect(rowList.every((row) => row.exchange === "Binance" && row.interval === "1m")).toBe(true);

    return rowList
      .map((row) => ({
        symbol: row.symbol,
        time: Number(row.time),
        open: row.open ?? Number.NaN,
        high: row.high ?? Number.NaN,
        low: row.low ?? Number.NaN,
        close: row.close ?? Number.NaN,
      }))
      .sort(compareKline);
  }

  async function readPauseRowList(): Promise<AddressPauseRow[]> {
    return reader<AddressPauseRow[]>`
      SELECT source_address AS "sourceAddress", reason, paused_until::text AS "pausedUntil"
      FROM address_pause
      ORDER BY source_address
    `;
  }

  async function waitForPauseRow(): Promise<void> {
    await waitUntil({
      isReady: async () => (await readPauseRowList()).length > 0,
      timeoutMs: POLL_WAIT_MS,
      description: "the saved pause row",
    });
  }

  async function waitForAlert(harness: AppHarness, text: string): Promise<void> {
    await waitUntil({
      isReady: () => harness.alertTextList.some((alertText) => alertText.includes(text)),
      timeoutMs: POLL_WAIT_MS,
      description: `the alert containing: ${text}`,
    });
  }

  async function waitForOpenInterestRequest(exchange: ScriptedExchange, sourceAddress: string): Promise<void> {
    await waitUntil({
      isReady: () => exchange.countRequestList(sourceAddress, ScriptedRequestKindEnum.OpenInterest) > 0,
      timeoutMs: POLL_WAIT_MS,
      description: `an open interest request from ${sourceAddress}`,
    });
  }

  function createServerTimeReply(overrides: Partial<ExchangeResponse<number>>): ExchangeResponse<number> {
    return createExchangeResponse<number>({ value: null, ...overrides });
  }

  async function runBannedAddressFirstRun(serverTimeReply: ExchangeResponse<number>): Promise<void> {
    const exchange = createMainExchange();

    exchange.serverTimeReplyBySourceAddress.set(ADDRESS_A, serverTimeReply);

    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForPauseRow();
    await harness.app.stop();
  }

  async function runSecondStartAndExpectNoRequestFromAddressA(): Promise<AppHarness> {
    const exchange = createMainExchange();
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForOpenInterestRequest(exchange, ADDRESS_B);
    await pause(FLUSH_WAIT_MS);
    await harness.app.stop();

    expect(exchange.requestRecordList.filter((record) => record.sourceAddress === ADDRESS_A)).toEqual([]);
    expect(harness.createdClientAddressList).toEqual([ADDRESS_A, ADDRESS_B]);

    return harness;
  }

  async function waitForPollCount(exchange: ScriptedExchange, symbolList: string[], pollCount: number): Promise<void> {
    await waitUntil({
      isReady: () => symbolList.every((symbol) => exchange.getPollCount(symbol) >= pollCount),
      timeoutMs: POLL_WAIT_MS,
      description: `${String(pollCount)} polls of every symbol`,
    });
  }

  async function pause(delayMs: number): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
  }

  async function createEmptyDatabase(databaseName: string): Promise<string> {
    await reader.unsafe(`CREATE DATABASE ${databaseName}`);

    return buildDatabaseUrl(postgresInstance.databaseUrl, databaseName);
  }

  async function waitForNotReadyRecordCount(harness: AppHarness, recordCount: number): Promise<void> {
    await waitUntil({
      isReady: () =>
        harness.memoryLogger.recordList.filter((record) => record.msg === "database not ready at start").length >=
        recordCount,
      timeoutMs: POLL_WAIT_MS,
      description: `${String(recordCount)} records about the database that is not ready`,
    });
  }

  function createBannedReply(retryAfterMs: number): ExchangeResponse<OpenInterestReading> {
    return createExchangeResponse<OpenInterestReading>({
      outcome: ExchangeOutcomeEnum.Banned,
      httpStatus: 418,
      value: null,
      retryAfterMs,
      errorCode: -1003,
      errorText: "IP banned",
    });
  }

  async function runFirstRunWithTwoBansOnAddressA(): Promise<FirstRunWithTwoBans> {
    const exchange = createMainExchange();

    exchange.openInterestReplyQueueBySourceAddress.set(ADDRESS_A, [
      { response: createBannedReply(SHORT_BAN_MS), delayMs: FIRST_REPLY_DELAY_MS },
      { response: createBannedReply(VERY_LONG_BAN_MS), delayMs: SECOND_REPLY_DELAY_MS },
    ]);

    const startedAt = Date.now();
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitUntil({
      isReady: async () => {
        const [row] = await readPauseRowList();

        return row !== undefined && Number(row.pausedUntil) >= startedAt + VERY_LONG_BAN_MS;
      },
      timeoutMs: POLL_WAIT_MS,
      description: "the saved pause with the long term",
    });
    await harness.app.stop();

    return { startedAt, alertTextList: harness.alertTextList };
  }

  beforeAll(async () => {
    postgresInstance = await startPostgresContainer();
    reader = postgres(postgresInstance.databaseUrl, { max: 1, onnotice: false });
  });

  afterAll(async () => {
    await reader.end({ timeout: 5 });
    await postgresInstance.stop();
  });

  beforeEach(async () => {
    await reader`TRUNCATE open_interest_history, address_pause`;
  });

  afterEach(async () => {
    for (const harness of harnessList.splice(0)) {
      await harness.dispose();
    }
  });

  it("writes the main path: no row for the first seen minute, full rows for the next ones", async () => {
    const exchange = createMainExchange();
    const symbolList = Object.keys(OPEN_INTEREST_LIST_BY_SYMBOL);
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForPollCount(exchange, symbolList, MAIN_STEP_COUNT);
    await pause(FLUSH_WAIT_MS);
    await harness.app.stop();

    const expectedKlineList = symbolList
      .flatMap((symbol) =>
        computeExpectedKlineList(
          symbol,
          buildPollStepList({ baseTime: BASE_TIME, openInterestList: OPEN_INTEREST_LIST_BY_SYMBOL[symbol] ?? [] }),
        ),
      )
      .sort(compareKline);
    const actualKlineList = await readKlineList();

    expect(expectedKlineList).toHaveLength(symbolList.length * 3);
    expect(actualKlineList).toEqual(expectedKlineList);
    expect(actualKlineList.filter((kline) => kline.time === BASE_TIME)).toEqual([]);
    expect(actualKlineList.some((kline) => kline.symbol === SYMBOL_WITH_CHINESE_NAME)).toBe(true);
    expect(exchange.countRequestList(ADDRESS_A, ScriptedRequestKindEnum.OpenInterest)).toBeGreaterThan(0);
    expect(exchange.countRequestList(ADDRESS_B, ScriptedRequestKindEnum.OpenInterest)).toBeGreaterThan(0);
  });

  it("fills the minutes skipped by a quiet symbol with rows of the last known value", async () => {
    const symbol = "QUIETUSDT";
    const repeatedStep = createStep(1, 0, 20);
    const exchange = createSingleSymbolExchange(symbol, [
      createStep(0, 0, 10),
      createStep(0, 20, 11),
      repeatedStep,
      repeatedStep,
      repeatedStep,
      repeatedStep,
      createStep(4, 10, 50),
      createStep(4, 30, 60),
    ]);
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForPollCount(exchange, [symbol], 8);
    await pause(FLUSH_WAIT_MS);
    await harness.app.stop();

    const filledKline = (minute: number): ExpectedKline => ({
      symbol,
      time: BASE_TIME + minute * MINUTE_MS,
      open: 20,
      high: 20,
      low: 20,
      close: 20,
    });

    expect(await readKlineList()).toEqual([
      filledKline(1),
      filledKline(2),
      filledKline(3),
      { symbol, time: BASE_TIME + 4 * MINUTE_MS, open: 50, high: 60, low: 50, close: 60 },
    ]);
  });

  it("continues the minute after a restart without breaking the row written by the first run", async () => {
    const symbolList = ["AAAUSDT", "BBBUSDT"];
    const firstRunExchange = createScriptedExchange({
      symbolList,
      pollStepListBySymbol: {
        AAAUSDT: buildPollStepList({ baseTime: BASE_TIME, openInterestList: [10, 12, 8, 20, 25] }),
        BBBUSDT: buildPollStepList({ baseTime: BASE_TIME, openInterestList: [10, 12, 8, 20, 25] }),
      },
    });
    const secondRunExchange = createScriptedExchange({
      symbolList,
      pollStepListBySymbol: {
        AAAUSDT: buildPollStepList({ baseTime: BASE_TIME + 100_000, openInterestList: [18, 30, 5] }),
        BBBUSDT: buildPollStepList({ baseTime: BASE_TIME + 100_000, openInterestList: [30, 40, 35] }),
      },
    });
    const firstHarness = startHarness({
      exchange: firstRunExchange,
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: [ADDRESS_A],
    });

    await firstHarness.app.start();
    await waitForPollCount(firstRunExchange, symbolList, 5);
    await pause(FLUSH_WAIT_MS);
    await firstHarness.app.stop();

    const minuteOne = BASE_TIME + MINUTE_MS;
    const minuteTwo = BASE_TIME + 2 * MINUTE_MS;

    expect(await readKlineList()).toEqual([
      { symbol: "AAAUSDT", time: minuteOne, open: 20, high: 25, low: 20, close: 25 },
      { symbol: "BBBUSDT", time: minuteOne, open: 20, high: 25, low: 20, close: 25 },
    ]);

    const secondHarness = startHarness({
      exchange: secondRunExchange,
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: [ADDRESS_A],
    });

    await secondHarness.app.start();
    await waitForPollCount(secondRunExchange, symbolList, 3);
    await pause(FLUSH_WAIT_MS);
    await secondHarness.app.stop();

    expect(await readKlineList()).toEqual([
      { symbol: "AAAUSDT", time: minuteOne, open: 20, high: 25, low: 18, close: 18 },
      { symbol: "AAAUSDT", time: minuteTwo, open: 30, high: 30, low: 5, close: 5 },
      { symbol: "BBBUSDT", time: minuteOne, open: 20, high: 30, low: 20, close: 30 },
      { symbol: "BBBUSDT", time: minuteTwo, open: 40, high: 40, low: 35, close: 35 },
    ]);
  });

  it("refuses to start without any source address on the interfaces and sends no request", async () => {
    const exchange = createMainExchange();
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: ["192.168.0.5"],
    });

    await expect(harness.app.start()).rejects.toThrow(
      `No source address from SOURCE_ADDRESS_LIST is present on the network interfaces: ${ADDRESS_A}, ${ADDRESS_B}`,
    );

    expect(exchange.requestRecordList).toEqual([]);
    expect(harness.createdClientAddressList).toEqual([]);
    expect(harness.alertTextList).toEqual([
      expect.stringMatching(
        new RegExp(
          `^\\[oi-parser-binance\\] \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2} UTC\\nNo source address from SOURCE_ADDRESS_LIST is present on the network interfaces: ${ADDRESS_A}, ${ADDRESS_B}$`,
        ),
      ),
    ]);
    expect(harness.memoryLogger.recordList.some((record) => record.alertKey === "fatal-no-address")).toBe(true);

    await harness.app.stop();
  });

  it("works on the remaining address and raises an alert about the missing one", async () => {
    const exchange = createMainExchange();
    const symbolList = Object.keys(OPEN_INTEREST_LIST_BY_SYMBOL);
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_B],
    });

    await harness.app.start();
    await waitForPollCount(exchange, symbolList, MAIN_STEP_COUNT);
    await waitUntil({
      isReady: () =>
        harness.alertTextList.some((text) => text.includes(`Address ${ADDRESS_A} is not present on the network`)),
      timeoutMs: POLL_WAIT_MS,
      description: "the alert about the missing address",
    });
    await waitUntil({
      isReady: () => harness.memoryLogger.recordList.some((record) => record.msg === "minute summary"),
      timeoutMs: SUMMARY_WAIT_MS,
      description: "the first minute summary",
    });

    expect(harness.memoryLogger.recordList.find((record) => record.msg === "minute summary")).toMatchObject({
      summary: { context: { pausedAddressList: [ADDRESS_A], activeAddressCount: 1 } },
    });

    await harness.app.stop();

    expect(harness.createdClientAddressList).toEqual([ADDRESS_B]);
    expect(exchange.requestRecordList.filter((record) => record.sourceAddress === ADDRESS_A)).toEqual([]);
    expect(exchange.countRequestList(ADDRESS_B, ScriptedRequestKindEnum.OpenInterest)).toBeGreaterThan(0);
  });

  it("stops sending from an address banned at the probe request and lists it as paused in the summary", async () => {
    const exchange = createMainExchange();
    const symbolList = Object.keys(OPEN_INTEREST_LIST_BY_SYMBOL);

    exchange.serverTimeReplyBySourceAddress.set(
      ADDRESS_A,
      createExchangeResponse<number>({
        outcome: ExchangeOutcomeEnum.Banned,
        value: null,
        httpStatus: 418,
        retryAfterMs: 60_000,
        errorCode: -1003,
        errorText: "IP banned",
      }),
    );

    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForPollCount(exchange, symbolList, MAIN_STEP_COUNT);
    await waitUntil({
      isReady: () => harness.alertTextList.some((text) => text.includes(`Address ${ADDRESS_A} paused: banned`)),
      timeoutMs: POLL_WAIT_MS,
      description: "the alert about the banned address",
    });

    expect(exchange.requestRecordList.filter((record) => record.sourceAddress === ADDRESS_A)).toMatchObject([
      { sourceAddress: ADDRESS_A, kind: ScriptedRequestKindEnum.ServerTime, symbol: null },
    ]);
    expect(exchange.countRequestList(ADDRESS_B, ScriptedRequestKindEnum.OpenInterest)).toBeGreaterThan(0);

    await waitUntil({
      isReady: () => harness.memoryLogger.recordList.some((record) => record.msg === "minute summary"),
      timeoutMs: SUMMARY_WAIT_MS,
      description: "the first minute summary",
    });

    const summaryRecord = harness.memoryLogger.recordList.find((record) => record.msg === "minute summary");

    expect(summaryRecord).toMatchObject({
      summary: { context: { pausedAddressList: [ADDRESS_A], activeAddressCount: 1, symbolCount: symbolList.length } },
    });
    expect(exchange.requestRecordList.filter((record) => record.sourceAddress === ADDRESS_A)).toHaveLength(1);

    await harness.app.stop();
  });

  it("stops asking the exchange about a symbol after the first rejection and keeps reading the others", async () => {
    const goodSymbolList = ["AAAUSDT", "BBBUSDT"];
    const rejectedSymbol = "BADUSDT";
    const pollStepListBySymbol: Record<string, ScriptedPollStep[]> = {};

    for (const symbol of [...goodSymbolList, rejectedSymbol]) {
      pollStepListBySymbol[symbol] = buildPollStepList({ baseTime: BASE_TIME, openInterestList: [1, 2, 3] });
    }

    const exchange = createScriptedExchange({ symbolList: [...goodSymbolList, rejectedSymbol], pollStepListBySymbol });

    exchange.rejectedSymbolSet.add(rejectedSymbol);

    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForPollCount(exchange, goodSymbolList, 10);
    await harness.app.stop();

    expect(exchange.countSymbolRequestList(rejectedSymbol)).toBe(1);
    expect(exchange.countSymbolRequestList("AAAUSDT")).toBeGreaterThanOrEqual(10);
  });

  it("writes everything accumulated on stop, sends nothing afterwards and tolerates a second stop", async () => {
    const exchange = createMainExchange();
    const symbolList = Object.keys(OPEN_INTEREST_LIST_BY_SYMBOL);
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
      flushIntervalMs: 60_000,
    });

    await harness.app.start();
    await waitForPollCount(exchange, symbolList, MAIN_STEP_COUNT);

    expect(await readRowList()).toEqual([]);

    const firstStop = harness.app.stop();
    const secondStop = harness.app.stop();

    expect(secondStop).toBe(firstStop);

    await firstStop;

    const requestCountAfterStop = exchange.requestRecordList.length;
    const expectedKlineList = symbolList
      .flatMap((symbol) =>
        computeExpectedKlineList(
          symbol,
          buildPollStepList({ baseTime: BASE_TIME, openInterestList: OPEN_INTEREST_LIST_BY_SYMBOL[symbol] ?? [] }),
        ),
      )
      .sort(compareKline);

    await pause(FLUSH_WAIT_MS);

    expect(exchange.requestRecordList).toHaveLength(requestCountAfterStop);
    expect(await readKlineList()).toEqual(expectedKlineList);
    expect([...exchange.destroyedAddressList].sort()).toEqual([ADDRESS_A, ADDRESS_B]);
    await expect(harness.app.stop()).resolves.toBeUndefined();
  });

  it("refreshes the symbol list on its own: a new symbol starts being polled, a vanished one stops", async () => {
    const firstSymbol = "AAAUSDT";
    const keptSymbol = "BBBUSDT";
    const newSymbol = "CCCUSDT";
    const pollStepListBySymbol: Record<string, ScriptedPollStep[]> = {};

    for (const symbol of [firstSymbol, keptSymbol, newSymbol]) {
      pollStepListBySymbol[symbol] = buildPollStepList({ baseTime: BASE_TIME, openInterestList: [1, 2, 3] });
    }

    const exchange = createScriptedExchange({ symbolList: [firstSymbol, keptSymbol], pollStepListBySymbol });
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: [ADDRESS_A],
      symbolRefreshIntervalMs: 300,
    });

    await harness.app.start();
    await waitForPollCount(exchange, [firstSymbol, keptSymbol], 3);

    expect(exchange.countSymbolRequestList(newSymbol)).toBe(0);

    exchange.symbolList = [keptSymbol, newSymbol];

    await waitUntil({
      isReady: () => exchange.getPollCount(newSymbol) >= 1,
      timeoutMs: POLL_WAIT_MS,
      description: "the first poll of the new symbol",
    });

    const vanishedSymbolRequestCount = exchange.countSymbolRequestList(firstSymbol);

    await pause(FLUSH_WAIT_MS);
    await harness.app.stop();

    expect(exchange.countSymbolRequestList(firstSymbol)).toBe(vanishedSymbolRequestCount);
    expect(exchange.countSymbolRequestList(keptSymbol)).toBeGreaterThan(3);
  });

  it("writes the change from a response that arrives after the stop request, because the workers stop before the final write", async () => {
    const symbol = "LATEUSDT";
    const stepList = [createStep(0, 0, 10), createStep(0, 20, 12), createStep(1, 0, 20)];
    const exchange = createSingleSymbolExchange(symbol, stepList);
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitUntil({
      isReady: async () => (await readRowList()).length === 1,
      timeoutMs: POLL_WAIT_MS,
      description: "the row of the second minute",
    });

    expect(await readKlineList()).toEqual([
      { symbol, time: BASE_TIME + MINUTE_MS, open: 20, high: 20, low: 20, close: 20 },
    ]);

    const pollCountBeforeLateStep = exchange.getPollCount(symbol);

    exchange.responseDelayMs = LATE_RESPONSE_DELAY_MS;
    stepList.push(createStep(1, 20, 25));

    await waitUntil({
      isReady: () => exchange.getPollCount(symbol) > pollCountBeforeLateStep,
      timeoutMs: POLL_WAIT_MS,
      description: "the request that will bring the late value",
    });
    await harness.app.stop();

    expect(await readKlineList()).toEqual([
      { symbol, time: BASE_TIME + MINUTE_MS, open: 20, high: 25, low: 20, close: 25 },
    ]);
  });

  it("waits on a database without the table instead of finishing: alert raised, no request, the stop interrupts", async () => {
    const databaseUrl = await createEmptyDatabase("empty_database_waiting");
    const exchange = createMainExchange();
    const harness = createAppHarness({
      databaseUrl,
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
      databaseRetryMs: DATABASE_RETRY_TEST_MS,
      databaseNotReadyAlertAfterMs: DATABASE_ALERT_AFTER_TEST_MS,
    });
    let isStartSettled = false;

    harnessList.push(harness);

    const startPromise = harness.app.start().finally(() => {
      isStartSettled = true;
    });

    await waitForAlert(harness, "Database is not ready at start");
    await waitForNotReadyRecordCount(harness, 3);

    expect(isStartSettled).toBe(false);
    expect(exchange.requestRecordList).toEqual([]);
    expect(harness.createdClientAddressList).toEqual([]);

    const notReadyRecord = harness.memoryLogger.recordList.find(
      (record) => record.msg === "database not ready at start",
    );

    expect(JSON.stringify(notReadyRecord)).toContain("open_interest_history_1m is missing");
    expect(JSON.stringify(harness.memoryLogger.recordList)).not.toContain("oi_test:oi_test@");
    expect(harness.alertTextList.filter((text) => text.includes("Database is not ready at start"))).toHaveLength(1);

    const stopPromise = harness.app.stop();

    await expect(startPromise).resolves.toBeUndefined();
    await stopPromise;

    expect(isStartSettled).toBe(true);
    expect(exchange.requestRecordList).toEqual([]);
    expect(harness.createdClientAddressList).toEqual([]);
  });

  it("carries on to the end of the start when the tables appear while the app is waiting", async () => {
    const databaseUrl = await createEmptyDatabase("empty_database_migrated");
    const exchange = createMainExchange();
    const harness = createAppHarness({
      databaseUrl,
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
      databaseRetryMs: DATABASE_RETRY_TEST_MS,
      databaseNotReadyAlertAfterMs: DATABASE_ALERT_AFTER_TEST_MS,
    });

    harnessList.push(harness);

    const startPromise = harness.app.start();

    await waitForNotReadyRecordCount(harness, 2);

    expect(exchange.requestRecordList).toEqual([]);

    await runDbmate(databaseUrl, ["--migrations-dir", MIGRATIONS_DIR, "--no-dump-schema", "up"]);
    await startPromise;
    await waitForOpenInterestRequest(exchange, ADDRESS_A);
    await waitForOpenInterestRequest(exchange, ADDRESS_B);
    await waitForAlert(harness, "Started:");

    expect(harness.createdClientAddressList).toEqual([ADDRESS_A, ADDRESS_B]);
    expect(exchange.countRequestList(ADDRESS_A, ScriptedRequestKindEnum.ServerTime)).toBe(1);
  });

  it("keeps an address banned at the probe request closed after a restart: no request from it at all", async () => {
    const exchange = createMainExchange();
    const symbolList = Object.keys(OPEN_INTEREST_LIST_BY_SYMBOL);

    exchange.serverTimeReplyBySourceAddress.set(
      ADDRESS_A,
      createServerTimeReply({
        outcome: ExchangeOutcomeEnum.Banned,
        httpStatus: 418,
        retryAfterMs: LONG_BAN_MS,
        errorCode: -1003,
        errorText: "IP banned",
      }),
    );

    const firstHarness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });
    const bannedAt = Date.now();

    await firstHarness.app.start();
    await waitForPauseRow();
    await firstHarness.app.stop();

    const [savedRow] = await readPauseRowList();

    expect(savedRow).toMatchObject({ sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned });
    expect(Math.abs(Number(savedRow?.pausedUntil) - (bannedAt + LONG_BAN_MS + 1000))).toBeLessThan(
      PERSIST_TOLERANCE_MS,
    );

    const secondExchange = createMainExchange();
    const secondHarness = startHarness({
      exchange: secondExchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await secondHarness.app.start();
    await waitForPollCount(secondExchange, symbolList, MAIN_STEP_COUNT);
    await waitForAlert(secondHarness, "restored after restart");
    await waitUntil({
      isReady: () => secondHarness.memoryLogger.recordList.some((record) => record.msg === "minute summary"),
      timeoutMs: SUMMARY_WAIT_MS,
      description: "the first minute summary",
    });

    expect(secondHarness.memoryLogger.recordList.find((record) => record.msg === "minute summary")).toMatchObject({
      summary: { context: { pausedAddressList: [ADDRESS_A], activeAddressCount: 1 } },
    });

    await pause(FLUSH_WAIT_MS);
    await secondHarness.app.stop();

    expect(secondExchange.requestRecordList.filter((record) => record.sourceAddress === ADDRESS_A)).toEqual([]);
    expect(secondExchange.countRequestList(ADDRESS_B, ScriptedRequestKindEnum.OpenInterest)).toBeGreaterThan(0);
    expect(
      secondHarness.alertTextList.filter(
        (text) => text.includes(`Address ${ADDRESS_A} paused: banned`) && text.includes("restored after restart"),
      ),
    ).toHaveLength(1);
    expect(await readKlineList()).toHaveLength(symbolList.length * 3);
    expect(await readPauseRowList()).toEqual([savedRow]);
  });

  it("saves a ban without a named term for three days and keeps the address closed after a restart", async () => {
    const bannedAt = Date.now();

    await runBannedAddressFirstRun(
      createServerTimeReply({
        outcome: ExchangeOutcomeEnum.Banned,
        httpStatus: 418,
        errorCode: -1003,
        errorText: "IP banned",
      }),
    );

    const [savedRow] = await readPauseRowList();

    expect(savedRow).toMatchObject({ sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned });
    expect(Math.abs(Number(savedRow?.pausedUntil) - (bannedAt + UNKNOWN_BAN_PERSIST_MS))).toBeLessThan(
      PERSIST_TOLERANCE_MS,
    );

    const secondHarness = await runSecondStartAndExpectNoRequestFromAddressA();

    expect(secondHarness.alertTextList.some((text) => text.includes("restored after restart"))).toBe(true);
  });

  it.each([
    {
      name: "rate limit",
      reply: { outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 30_000 },
      reason: AddressPauseReasonEnum.RateLimited,
      pauseMs: 30_000,
    },
    {
      name: "forbidden",
      reply: { outcome: ExchangeOutcomeEnum.Forbidden, httpStatus: 403 },
      reason: AddressPauseReasonEnum.Forbidden,
      pauseMs: LONG_BAN_MS,
    },
  ])("saves a pause caused by the $name answer of the exchange", async ({ reply, reason, pauseMs }) => {
    const answeredAt = Date.now();

    await runBannedAddressFirstRun(createServerTimeReply(reply));

    const rowList = await readPauseRowList();

    expect(rowList).toHaveLength(1);
    expect(rowList[0]).toMatchObject({ sourceAddress: ADDRESS_A, reason });
    expect(Math.abs(Number(rowList[0]?.pausedUntil) - (answeredAt + pauseMs))).toBeLessThan(PERSIST_TOLERANCE_MS);

    await runSecondStartAndExpectNoRequestFromAddressA();
  });

  it("does not save a pause caused by the weight threshold", async () => {
    const exchange = createMainExchange();

    exchange.serverTimeReplyBySourceAddress.set(
      ADDRESS_A,
      createExchangeResponse<number>({ value: Date.now(), usedWeight: 2400 }),
    );

    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForAlert(harness, `Address ${ADDRESS_A} paused: weightThreshold`);
    await pause(FLUSH_WAIT_MS);
    await harness.app.stop();

    expect(await readPauseRowList()).toEqual([]);
  });

  it("does not save a pause caused by a series of failed requests", async () => {
    const exchange = createMainExchange();

    exchange.openInterestReplyBySourceAddress.set(
      ADDRESS_A,
      createExchangeResponse<OpenInterestReading>({
        outcome: ExchangeOutcomeEnum.Failed,
        httpStatus: null,
        value: null,
        errorText: "connection reset",
      }),
    );

    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForAlert(harness, `Address ${ADDRESS_A} paused: failureBackoff`);
    await pause(FLUSH_WAIT_MS);
    await harness.app.stop();

    expect(await readPauseRowList()).toEqual([]);
  });

  it("ignores a saved pause that has already expired: the address works and the probe request goes out", async () => {
    await reader`
      INSERT INTO address_pause (source_address, reason, paused_until, updated_at)
      VALUES (${ADDRESS_A}, 'banned', ${Date.now() - 1000}, ${Date.now() - 60_000})
    `;

    const exchange = createMainExchange();
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForOpenInterestRequest(exchange, ADDRESS_A);
    await waitForOpenInterestRequest(exchange, ADDRESS_B);
    await harness.app.stop();

    expect(exchange.countRequestList(ADDRESS_A, ScriptedRequestKindEnum.ServerTime)).toBe(1);
    expect(harness.alertTextList.some((text) => text.includes("restored after restart"))).toBe(false);
  });

  it("keeps working when saving a pause fails, and the log record has no connection string", async () => {
    const exchange = createMainExchange();

    exchange.serverTimeReplyBySourceAddress.set(
      ADDRESS_A,
      createServerTimeReply({
        outcome: ExchangeOutcomeEnum.Banned,
        httpStatus: 418,
        retryAfterMs: LONG_BAN_MS,
        errorCode: -1003,
        errorText: "IP banned",
      }),
    );

    const databaseUrl = postgresInstance.databaseUrl;
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
      createAddressPauseStore: (args) => ({
        ...createAddressPauseStore(args),
        savePause: () => Promise.reject(new Error(`connection to ${databaseUrl} lost`)),
      }),
    });

    await harness.app.start();
    await waitUntil({
      isReady: () => harness.memoryLogger.recordList.some((record) => record.msg === "address pause save failed"),
      timeoutMs: POLL_WAIT_MS,
      description: "the error record about the failed save",
    });
    await waitForOpenInterestRequest(exchange, ADDRESS_B);

    const errorRecord = harness.memoryLogger.recordList.find((record) => record.msg === "address pause save failed");
    const url = new URL(databaseUrl);

    expect(errorRecord).toMatchObject({ level: 50, sourceAddress: ADDRESS_A });
    expect(JSON.stringify(errorRecord)).not.toContain(databaseUrl);
    expect(JSON.stringify(errorRecord)).not.toContain(`${url.username}:${url.password}@`);
    expect(JSON.stringify(errorRecord)).toContain("postgres://***");
    expect(await readPauseRowList()).toEqual([]);

    await harness.app.stop();
  });

  it("saves a ban that arrives on a request still in flight when the stop is called", async () => {
    const exchange = createMainExchange();

    exchange.responseDelayMs = IN_FLIGHT_DELAY_MS;
    exchange.openInterestReplyBySourceAddress.set(
      ADDRESS_A,
      createExchangeResponse<OpenInterestReading>({
        outcome: ExchangeOutcomeEnum.Banned,
        httpStatus: 418,
        value: null,
        retryAfterMs: LONG_BAN_MS,
        errorCode: -1003,
        errorText: "IP banned",
      }),
    );

    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForOpenInterestRequest(exchange, ADDRESS_A);

    expect(await readPauseRowList()).toEqual([]);

    await harness.app.stop();

    expect(await readPauseRowList()).toMatchObject([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned },
    ]);
  });

  it("keeps the longest term when a second ban with a longer term arrives on a request still in flight", async () => {
    const { startedAt, alertTextList } = await runFirstRunWithTwoBansOnAddressA();
    const rowList = await readPauseRowList();

    expect(rowList).toHaveLength(1);
    expect(rowList[0]).toMatchObject({ sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned });
    expect(Number(rowList[0]?.pausedUntil)).toBeGreaterThanOrEqual(startedAt + VERY_LONG_BAN_MS);
    expect(Number(rowList[0]?.pausedUntil)).toBeLessThan(Date.now() + VERY_LONG_BAN_MS + PERSIST_TOLERANCE_MS);

    const extensionAlertList = alertTextList.filter((text) => text.includes("exchange pause extended until"));

    expect(extensionAlertList).toHaveLength(1);
    expect(extensionAlertList[0]).toContain(`Address ${ADDRESS_A} exchange pause extended until`);
  });

  it("saves a rate limit that comes while the address already stands on a pause for the weight threshold", async () => {
    const exchange = createMainExchange();
    const weightReply = createExchangeResponse<OpenInterestReading>({
      value: { symbol: "AAAUSDT", openInterest: 1, exchangeTime: BASE_TIME },
      usedWeight: 2400,
    });
    const rateLimitedReply = createExchangeResponse<OpenInterestReading>({
      outcome: ExchangeOutcomeEnum.RateLimited,
      httpStatus: 429,
      value: null,
      retryAfterMs: RATE_LIMIT_MS,
    });

    exchange.openInterestReplyQueueBySourceAddress.set(ADDRESS_A, [
      { response: weightReply, delayMs: FIRST_REPLY_DELAY_MS },
      { response: rateLimitedReply, delayMs: SECOND_REPLY_DELAY_MS },
    ]);

    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForAlert(harness, `Address ${ADDRESS_A} paused: weightThreshold`);
    await waitForPauseRow();

    const answeredAt = Date.now();
    const rowList = await readPauseRowList();

    expect(rowList).toHaveLength(1);
    expect(rowList[0]).toMatchObject({ sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.RateLimited });
    expect(Math.abs(Number(rowList[0]?.pausedUntil) - (answeredAt + RATE_LIMIT_MS))).toBeLessThan(PERSIST_TOLERANCE_MS);

    await harness.app.stop();
  });

  it("sends no request from address A after a restart that falls between the short and the long term", async () => {
    await runFirstRunWithTwoBansOnAddressA();

    const secondHarness = await runSecondStartAndExpectNoRequestFromAddressA();

    expect(secondHarness.alertTextList.some((text) => text.includes("restored after restart"))).toBe(true);
    expect(await readPauseRowList()).toHaveLength(1);
  });

  it("returns an address with a restored pause to work only after the saved term and does not save it again", async () => {
    const boundary = Date.now() + RESTORED_PAUSE_LENGTH_MS;

    await reader`
      INSERT INTO address_pause (source_address, reason, paused_until, updated_at)
      VALUES (${ADDRESS_A}, 'banned', ${boundary}, ${Date.now()})
    `;

    const exchange = createMainExchange();
    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await waitForOpenInterestRequest(exchange, ADDRESS_B);

    expect(exchange.requestRecordList.filter((record) => record.sourceAddress === ADDRESS_A)).toEqual([]);

    await waitForOpenInterestRequest(exchange, ADDRESS_A);

    const requestListOfAddressA = exchange.requestRecordList.filter((record) => record.sourceAddress === ADDRESS_A);

    expect(requestListOfAddressA.length).toBeGreaterThan(0);
    expect(requestListOfAddressA.every((record) => record.requestedAt >= boundary)).toBe(true);
    expect(exchange.countRequestList(ADDRESS_A, ScriptedRequestKindEnum.ServerTime)).toBe(0);

    await harness.app.stop();

    expect(await readPauseRowList()).toMatchObject([{ sourceAddress: ADDRESS_A, pausedUntil: String(boundary) }]);
  });

  it("repeats a failed save of a pause after 15 seconds, saves it and raises the alert about the failure", async () => {
    const exchange = createMainExchange();
    let saveCallCount = 0;

    exchange.serverTimeReplyBySourceAddress.set(
      ADDRESS_A,
      createServerTimeReply({
        outcome: ExchangeOutcomeEnum.Banned,
        httpStatus: 418,
        retryAfterMs: LONG_BAN_MS,
        errorCode: -1003,
        errorText: "IP banned",
      }),
    );

    const harness = startHarness({
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
      createAddressPauseStore: (args) => {
        const realStore = createAddressPauseStore(args);

        return {
          ...realStore,
          savePause: (pause) => {
            saveCallCount += 1;

            if (saveCallCount === 1) {
              return Promise.reject(new Error("connection lost"));
            }

            return realStore.savePause(pause);
          },
        };
      },
    });

    await harness.app.start();
    await waitForAlert(harness, `Could not store the pause of address ${ADDRESS_A}`);

    expect(await readPauseRowList()).toEqual([]);

    await waitUntil({
      isReady: async () => (await readPauseRowList()).length > 0,
      timeoutMs: PAUSE_SAVE_RETRY_WAIT_MS,
      description: "the pause row written by the repeated save",
    });

    expect(saveCallCount).toBe(2);
    expect(await readPauseRowList()).toMatchObject([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned },
    ]);
    expect(harness.memoryLogger.recordList.filter((record) => record.msg === "address pause save failed")).toHaveLength(
      1,
    );

    await harness.app.stop();
  });

  async function holdRequestsUntilStop(
    destroyAware: DestroyAwareExchange,
    holdKind: ScriptedRequestKindEnum,
    holdSourceAddress: string | null,
  ): Promise<void> {
    destroyAware.holdKind = holdKind;
    destroyAware.holdSourceAddress = holdSourceAddress;

    await waitUntil({
      isReady: () => destroyAware.heldRequestList.length > 0,
      timeoutMs: POLL_WAIT_MS,
      description: "a request held in flight",
    });

    destroyAware.holdKind = null;
  }

  it(
    "saves a ban that reaches a request of the service pass at the moment the exchange clients are destroyed",
    async () => {
      const destroyAware = createDestroyAwareExchange({
        exchange: createMainExchange(),
        destroyReply: DestroyReplyEnum.Banned,
        bannedRetryAfterMs: LONG_BAN_MS,
      });
      const harness = startHarness({
        exchange: destroyAware.exchange,
        sourceAddressList: [ADDRESS_A, ADDRESS_B],
        interfaceAddressList: [ADDRESS_A, ADDRESS_B],
        symbolRefreshIntervalMs: HOUSEKEEPING_INTERVAL_MS,
      });

      await harness.app.start();
      await holdRequestsUntilStop(destroyAware, ScriptedRequestKindEnum.SymbolList, null);

      const heldAddress = destroyAware.heldRequestList[0]?.sourceAddress;

      expect(await readPauseRowList()).toEqual([]);

      await harness.app.stop();

      expect(await readPauseRowList()).toMatchObject([
        { sourceAddress: heldAddress, reason: AddressPauseReasonEnum.Banned },
      ]);
    },
    STOP_TEST_TIMEOUT_MS,
  );

  it(
    "saves a ban that reaches a worker request which the stop did not wait for, at the moment the clients are destroyed",
    async () => {
      const destroyAware = createDestroyAwareExchange({
        exchange: createMainExchange(),
        destroyReply: DestroyReplyEnum.Banned,
        bannedRetryAfterMs: LONG_BAN_MS,
      });
      const harness = startHarness({
        exchange: destroyAware.exchange,
        sourceAddressList: [ADDRESS_A, ADDRESS_B],
        interfaceAddressList: [ADDRESS_A, ADDRESS_B],
      });

      await harness.app.start();
      await holdRequestsUntilStop(destroyAware, ScriptedRequestKindEnum.OpenInterest, ADDRESS_A);

      expect(await readPauseRowList()).toEqual([]);

      await harness.app.stop();

      expect(await readPauseRowList()).toMatchObject([
        { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned },
      ]);
    },
    STOP_TEST_TIMEOUT_MS,
  );

  it(
    "saves no pause and finishes the stop when the destroyed clients answer the cut requests with a failure",
    async () => {
      const exchange = createMainExchange();
      const destroyAware = createDestroyAwareExchange({
        exchange,
        destroyReply: DestroyReplyEnum.Failed,
        bannedRetryAfterMs: LONG_BAN_MS,
      });
      const harness = startHarness({
        exchange: destroyAware.exchange,
        sourceAddressList: [ADDRESS_A, ADDRESS_B],
        interfaceAddressList: [ADDRESS_A, ADDRESS_B],
      });

      await harness.app.start();
      await holdRequestsUntilStop(destroyAware, ScriptedRequestKindEnum.OpenInterest, ADDRESS_A);
      await harness.app.stop();

      expect(await readPauseRowList()).toEqual([]);
      expect([...exchange.destroyedAddressList].sort()).toEqual([ADDRESS_A, ADDRESS_B]);
      expect(harness.memoryLogger.recordList.some((record) => record.msg === "Shutdown step failed")).toBe(false);
    },
    STOP_TEST_TIMEOUT_MS,
  );
});
