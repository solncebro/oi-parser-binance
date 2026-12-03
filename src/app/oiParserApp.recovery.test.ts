import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createKlineWriter } from "../database/klineWriter.js";
import { createExchangeResponse } from "../polling/fakeBinanceClient.testHelper.js";
import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import { createAppHarness } from "./appHarness.testHelper.js";
import type { AppHarness } from "./appHarness.testHelper.types.js";
import type { FakeDataLagQueryState } from "./oiParserApp.recovery.testHelper.types.js";
import { buildPollStepList, createScriptedExchange } from "./scriptedExchange.testHelper.js";
import { createFakeAddressPauseStore, createFakeKlineWriter } from "./stubParts.testHelper.js";

vi.mock("../database/klineWriter.js", () => ({ createKlineWriter: vi.fn() }));

const ADDRESS_A = "10.5.0.1";
const ADDRESS_B = "10.5.0.2";
const SYMBOL_LIST = ["AAAUSDT", "BBBUSDT"];
const DATABASE_URL = "postgres://oi_test:oi_test@127.0.0.1:1/oi_test";
const MINUTE_MS = 60_000;
const SECOND_MS = 1000;
const HEADER_PATTERN = /^\[oi-parser-binance\] \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\n/;
const SINCE_PATTERN = "since \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2} UTC";

function createFakeDataLagQuery(): FakeDataLagQueryState {
  const state: FakeDataLagQueryState = {
    query: { readLatestRowTimeList: () => Promise.reject(new Error("not wired")), close: () => Promise.resolve() },
    readLatestRowTimeList: vi.fn(() => {
      const nowMs = Date.now();

      return Promise.resolve({
        serverNowMs: nowMs,
        rowList: SYMBOL_LIST.map((symbol) => ({ symbol, lastTimeMs: nowMs - state.lagMs })),
      });
    }),
    close: vi.fn(() => Promise.resolve()),
    createdUrlList: [],
    lagMs: 400_000,
  };

  state.query = { readLatestRowTimeList: state.readLatestRowTimeList, close: state.close };

  return state;
}

describe("oi parser app: recoveries", () => {
  let harness: AppHarness | null = null;

  function createExchange() {
    return createScriptedExchange({
      symbolList: SYMBOL_LIST,
      pollStepListBySymbol: {
        AAAUSDT: buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] }),
        BBBUSDT: buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] }),
      },
    });
  }

  function listAlertText(): string[] {
    return (harness?.alertTextList ?? []).map((text) => text.replace(HEADER_PATTERN, ""));
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 10, 29, 11, 45, 0));
    vi.mocked(createKlineWriter).mockReturnValue(createFakeKlineWriter());
  });

  afterEach(async () => {
    await harness?.dispose();
    harness = null;
    vi.useRealTimers();
  });

  it("reports that the database is ready again after a long outage at the start", async () => {
    const writer = createFakeKlineWriter();

    writer.verifyFailure = new Error("connection refused");
    vi.mocked(createKlineWriter).mockReturnValue(writer);
    harness = createAppHarness({
      databaseUrl: DATABASE_URL,
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      exchange: createExchange(),
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: [ADDRESS_A],
    });

    const startPromise = harness.app.start();

    await vi.advanceTimersByTimeAsync(40 * SECOND_MS);

    expect(listAlertText()).toEqual(["Database is not ready at start: connection refused. Waiting"]);

    writer.verifyFailure = null;
    await vi.advanceTimersByTimeAsync(10 * SECOND_MS);
    await startPromise;

    expect(listAlertText().filter((text) => text.startsWith("Resolved"))).toEqual([
      expect.stringMatching(new RegExp(`^Resolved: Database not ready \\(${SINCE_PATTERN}, lasted \\d+ s\\)$`)),
    ]);
  });

  it("opens one data lag connection on the configured database, checks after ten minutes and closes it on stop", async () => {
    const fakeQuery = createFakeDataLagQuery();

    fakeQuery.lagMs = 30_000;
    harness = createAppHarness({
      databaseUrl: DATABASE_URL,
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      createDataLagQuery: (args) => {
        fakeQuery.createdUrlList.push(args.databaseUrl);

        return fakeQuery.query;
      },
      exchange: createExchange(),
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await vi.advanceTimersByTimeAsync(10 * MINUTE_MS - SECOND_MS);

    expect(fakeQuery.createdUrlList).toEqual([DATABASE_URL]);
    expect(fakeQuery.readLatestRowTimeList).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SECOND_MS + MINUTE_MS);

    expect(fakeQuery.readLatestRowTimeList.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(fakeQuery.close).not.toHaveBeenCalled();

    await harness.app.stop();

    expect(fakeQuery.close).toHaveBeenCalledTimes(1);

    const callCount = fakeQuery.readLatestRowTimeList.mock.calls.length;

    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);

    expect(fakeQuery.readLatestRowTimeList.mock.calls.length).toBe(callCount);
  });

  it("reports a data lag and, after two minutes of normal checks, the recovery", async () => {
    const fakeQuery = createFakeDataLagQuery();

    harness = createAppHarness({
      databaseUrl: DATABASE_URL,
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      createDataLagQuery: () => fakeQuery.query,
      exchange: createExchange(),
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await vi.advanceTimersByTimeAsync(11 * MINUTE_MS);

    expect(listAlertText()).toContain(
      "Data lag: median 6 min, 2 coins behind more than 5 min (worst: AAAUSDT 6 min, BBBUSDT 6 min)",
    );

    fakeQuery.lagMs = 30_000;
    await vi.advanceTimersByTimeAsync(3 * MINUTE_MS);

    expect(listAlertText().filter((text) => text.startsWith("Resolved: Data lag"))).toHaveLength(1);
  });

  it("counts a coin of the list that has no row yet as lagging", async () => {
    const fakeQuery = createFakeDataLagQuery();

    fakeQuery.readLatestRowTimeList.mockImplementation(() =>
      Promise.resolve({ serverNowMs: Date.now(), rowList: [{ symbol: "AAAUSDT", lastTimeMs: Date.now() - 30_000 }] }),
    );
    harness = createAppHarness({
      databaseUrl: DATABASE_URL,
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      createDataLagQuery: () => fakeQuery.query,
      exchange: createExchange(),
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await vi.advanceTimersByTimeAsync(11 * MINUTE_MS);

    expect(listAlertText()).toContain("Data lag: median 5 min, 1 coins behind more than 5 min (worst: AAAUSDT 30 s)");
  });

  it("reports that a pause that could not be stored is stored after the retry", async () => {
    const pauseStore = createFakeAddressPauseStore();
    const exchange = createExchange();

    pauseStore.savePauseFailure = new Error("connection lost");
    exchange.serverTimeReplyBySourceAddress.set(
      ADDRESS_A,
      createExchangeResponse<number>({
        value: null,
        outcome: ExchangeOutcomeEnum.Banned,
        httpStatus: 418,
        retryAfterMs: 300_000,
        errorCode: -1003,
        errorText: "IP banned",
      }),
    );
    harness = createAppHarness({
      databaseUrl: DATABASE_URL,
      createAddressPauseStore: () => pauseStore,
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
    });

    await harness.app.start();
    await vi.advanceTimersByTimeAsync(SECOND_MS);

    expect(listAlertText().some((text) => text.startsWith(`Could not store the pause of address ${ADDRESS_A}`))).toBe(
      true,
    );

    pauseStore.savePauseFailure = null;
    await vi.advanceTimersByTimeAsync(20 * SECOND_MS);

    expect(listAlertText().filter((text) => text.startsWith("Resolved: Address pause not stored"))).toEqual([
      expect.stringMatching(
        new RegExp(`^Resolved: Address pause not stored: ${ADDRESS_A} \\(${SINCE_PATTERN}, lasted \\d+ s\\)$`),
      ),
    ]);
  });
});
