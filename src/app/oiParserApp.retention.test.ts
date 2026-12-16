import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createKlineWriter } from "../database/klineWriter.js";
import { createAppHarness } from "./appHarness.testHelper.js";
import type { AppHarness } from "./appHarness.testHelper.types.js";
import type { FakeRetentionStoreState } from "./oiParserApp.retention.testHelper.types.js";
import { buildPollStepList, createScriptedExchange } from "./scriptedExchange.testHelper.js";
import { createFakeAddressPauseStore, createFakeKlineWriter } from "./stubParts.testHelper.js";

vi.mock("../database/klineWriter.js", () => ({ createKlineWriter: vi.fn() }));

const ADDRESS_A = "10.5.0.1";
const SYMBOL_LIST = ["AAAUSDT", "BBBUSDT"];
const DATABASE_URL = "postgres://oi_test:oi_test@127.0.0.1:1/oi_test";
const MINUTE_MS = 60_000;
const SECOND_MS = 1000;

function createFakeRetentionStore(): FakeRetentionStoreState {
  const state: FakeRetentionStoreState = {
    store: {
      readSymbolList: () => Promise.reject(new Error("not wired")),
      deleteRowsBefore: () => Promise.reject(new Error("not wired")),
      close: () => Promise.resolve(),
    },
    readSymbolList: vi.fn(() => Promise.resolve(["AAAUSDT"])),
    deleteRowsBefore: vi.fn(() => Promise.resolve(0)),
    close: vi.fn(() => Promise.resolve()),
    createdUrlList: [],
  };

  state.store = {
    readSymbolList: state.readSymbolList,
    deleteRowsBefore: state.deleteRowsBefore,
    close: state.close,
  };

  return state;
}

describe("oi parser app: old kline cleanup", () => {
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

  it("opens one connection on the configured database, cleans five minutes after the start and closes it on stop", async () => {
    const fakeStore = createFakeRetentionStore();

    harness = createAppHarness({
      databaseUrl: DATABASE_URL,
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      createKlineRetentionStore: (args) => {
        fakeStore.createdUrlList.push(args.databaseUrl);

        return fakeStore.store;
      },
      exchange: createExchange(),
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: [ADDRESS_A],
    });

    await harness.app.start();
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS - SECOND_MS);

    expect(fakeStore.createdUrlList).toEqual([DATABASE_URL]);
    expect(fakeStore.readSymbolList).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SECOND_MS + SECOND_MS);

    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(1);
    expect(fakeStore.deleteRowsBefore).toHaveBeenCalledTimes(1);
    expect(fakeStore.close).not.toHaveBeenCalled();

    await harness.app.stop();

    expect(fakeStore.close).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(180 * MINUTE_MS);

    expect(fakeStore.readSymbolList).toHaveBeenCalledTimes(1);
    expect(fakeStore.close).toHaveBeenCalledTimes(1);
  });

  it("closes the connection of the cleanup right after the connection of the data lag check", async () => {
    const fakeStore = createFakeRetentionStore();
    const closeOrder: string[] = [];

    fakeStore.close.mockImplementation(() => {
      closeOrder.push("retention");

      return Promise.resolve();
    });
    harness = createAppHarness({
      databaseUrl: DATABASE_URL,
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      createDataLagQuery: () => ({
        readLatestRowTimeList: () => Promise.reject(new Error("not wired")),
        close: () => {
          closeOrder.push("data lag");

          return Promise.resolve();
        },
      }),
      createKlineRetentionStore: () => fakeStore.store,
      exchange: createExchange(),
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: [ADDRESS_A],
    });

    await harness.app.start();
    await harness.app.stop();

    expect(closeOrder).toEqual(["data lag", "retention"]);
  });
});
