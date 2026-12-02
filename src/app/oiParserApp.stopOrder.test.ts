import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installFakeTelegram } from "../bot/fakeTelegram.testHelper.js";
import type { FakeTelegram } from "../bot/fakeTelegram.testHelper.types.js";
import { createKlineWriter } from "../database/klineWriter.js";
import { createExchangeResponse } from "../polling/fakeBinanceClient.testHelper.js";
import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import { createAppHarness, waitUntil } from "./appHarness.testHelper.js";
import type { AppHarness } from "./appHarness.testHelper.types.js";
import { buildPollStepList, createScriptedExchange } from "./scriptedExchange.testHelper.js";
import { createFakeAddressPauseStore, createFakeKlineWriter, createGate } from "./stubParts.testHelper.js";

vi.mock("../database/klineWriter.js", () => ({ createKlineWriter: vi.fn() }));
vi.mock("../health/diskSpace.js", () => ({ readDiskFreePercent: vi.fn(() => Promise.resolve(90)) }));

const ADDRESS_A = "10.5.0.1";
const ADDRESS_B = "10.5.0.2";
const SYMBOL_LIST = ["AAAUSDT", "BBBUSDT"];
const TELEGRAM = { botToken: "123456:ABC-def_1", chatIdList: ["1"] };
const DATABASE_URL = "postgres://oi_test:oi_test@127.0.0.1:1/oi_test";
const WAIT_MS = 5000;
const FLUSH_INTERVAL_MS = 600_000;

describe("oi parser app: stop order", () => {
  let fake: FakeTelegram;
  let harness: AppHarness;

  beforeEach(() => {
    fake = installFakeTelegram();
  });

  afterEach(async () => {
    await harness.dispose();
    fake.restore();
  });

  it("writes the last kline rows and pauses before stopping the bot and the data lag check", async () => {
    const writer = createFakeKlineWriter();
    const pauseStore = createFakeAddressPauseStore();
    const closeGate = createGate();
    const closeBotDatabase = vi.fn(() => closeGate.promise);
    const writeChangeList = vi.spyOn(writer, "writeChangeList");
    const exchange = createScriptedExchange({
      symbolList: SYMBOL_LIST,
      pollStepListBySymbol: {
        AAAUSDT: buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] }),
        BBBUSDT: buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] }),
      },
    });

    vi.mocked(createKlineWriter).mockReturnValue(writer);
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
      createBotDatabase: () => ({
        readServerTimeMs: () => Promise.resolve(Date.now()),
        readCoverage: () => Promise.resolve({ minuteCountBySymbol: {}, lastMinuteSymbolCount: 0 }),
        readLastTimeBySymbol: () => Promise.resolve({}),
        close: closeBotDatabase,
      }),
      exchange,
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
      telegram: TELEGRAM,
      flushIntervalMs: FLUSH_INTERVAL_MS,
    });

    await harness.app.start();
    await waitUntil({
      isReady: () => SYMBOL_LIST.every((symbol) => exchange.getPollCount(symbol) >= 2),
      timeoutMs: WAIT_MS,
      description: "both coins are polled twice",
    });

    expect(writeChangeList).not.toHaveBeenCalled();
    expect(pauseStore.savedPauseList).toEqual([]);

    pauseStore.savePauseFailure = null;

    const stopPromise = harness.app.stop();

    await waitUntil({
      isReady: () => closeBotDatabase.mock.calls.length > 0,
      timeoutMs: WAIT_MS,
      description: "the stop reaches the connection of the bot",
    });

    expect(writeChangeList).toHaveBeenCalled();
    expect(pauseStore.savedPauseList).toHaveLength(1);

    closeGate.open();
    await stopPromise;
  });
});
