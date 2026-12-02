import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTextUpdate, installFakeTelegram } from "../bot/fakeTelegram.testHelper.js";
import type { FakeTelegram } from "../bot/fakeTelegram.testHelper.types.js";
import { expectValidLayout, readPlainText } from "../bot/botMarkup.testHelper.js";
import { createKlineWriter } from "../database/klineWriter.js";
import { createAppHarness } from "./appHarness.testHelper.js";
import type { AppHarness } from "./appHarness.testHelper.types.js";
import { buildPollStepList, createScriptedExchange } from "./scriptedExchange.testHelper.js";
import { createFakeAddressPauseStore, createFakeKlineWriter } from "./stubParts.testHelper.js";

vi.mock("../database/klineWriter.js", () => ({ createKlineWriter: vi.fn() }));
vi.mock("../health/diskSpace.js", () => ({ readDiskFreePercent: vi.fn(() => Promise.resolve(90)) }));

const ADDRESS_A = "10.6.0.1";
const BOUNDARY_MS = Date.UTC(2026, 10, 29, 12, 0);
const OWN_CHAT_ID = "1";

function readLineList(text: string | undefined): string[] {
  expectValidLayout(text ?? "");

  return readPlainText(text ?? "")
    .split("\n")
    .filter((line) => line.length > 0);
}

describe("oi parser app: Telegram commands see the minute summaries", () => {
  let fake: FakeTelegram;
  let harness: AppHarness;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(BOUNDARY_MS - 10_000);
    fake = installFakeTelegram();
    vi.mocked(createKlineWriter).mockReturnValue(createFakeKlineWriter());
    harness = createAppHarness({
      databaseUrl: "postgres://oi_test:oi_test@127.0.0.1:1/oi_test",
      createAddressPauseStore: () => createFakeAddressPauseStore(),
      createBotDatabase: () => ({
        readServerTimeMs: () => Promise.resolve(Date.now()),
        readCoverage: () => Promise.resolve({ minuteCountBySymbol: {}, lastMinuteSymbolCount: 0 }),
        readLastTimeBySymbol: () => Promise.resolve({}),
        close: () => Promise.resolve(),
      }),
      exchange: createScriptedExchange({
        symbolList: ["AAAUSDT"],
        pollStepListBySymbol: { AAAUSDT: buildPollStepList({ baseTime: BOUNDARY_MS, openInterestList: [1, 2, 3] }) },
      }),
      sourceAddressList: [ADDRESS_A],
      interfaceAddressList: [ADDRESS_A],
      telegram: { botToken: "123456:ABC-def_1", chatIdList: [OWN_CHAT_ID] },
    });
  });

  afterEach(async () => {
    await harness.dispose();
    fake.restore();
    vi.useRealTimers();
  });

  it("shows the requests of the minute that has passed in the status answer", async () => {
    await harness.app.start();
    await vi.waitFor(() => {
      expect(fake.countCalls("getUpdates")).toBeGreaterThanOrEqual(1);
    });

    const firstPollCount = fake.countCalls("getUpdates");

    fake.enqueueUpdate(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
    await vi.waitFor(() => {
      expect(fake.countCalls("getUpdates")).toBeGreaterThan(firstPollCount);
    });

    expect(fake.getSentMessageList()[0]?.parseMode).toBe("MarkdownV2");
    expect(readLineList(fake.getSentMessageList()[0]?.text)).toContain("No minute summaries yet");

    await vi.advanceTimersByTimeAsync(15_000);

    const pollCountBefore = fake.countCalls("getUpdates");

    vi.setSystemTime(Date.now() + 5000);
    fake.enqueueUpdate(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 2));
    await vi.waitFor(() => {
      expect(fake.countCalls("getUpdates")).toBeGreaterThan(pollCountBefore);
    });

    const lineList = readLineList(fake.getSentMessageList()[1]?.text);

    expect(fake.getSentMessageList()[1]?.parseMode).toBe("MarkdownV2");
    expect(lineList.some((line) => /^Requests per minute · avg of \d+ min$/.test(line))).toBe(true);
    expect(lineList.some((line) => /^Address 1 +\d+$/.test(line))).toBe(true);
    expect(lineList.some((line) => /^Peak load +(\d+% of 2400|n\/a)$/.test(line))).toBe(true);
  });
});
