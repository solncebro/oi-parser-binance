import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTextUpdate, createUnauthorizedError, installFakeTelegram } from "../bot/fakeTelegram.testHelper.js";
import type { FakeTelegram } from "../bot/fakeTelegram.testHelper.types.js";
import { expectValidLayout, readPlainText } from "../bot/botMarkup.testHelper.js";
import type { LayoutExpectation } from "../bot/botMarkup.testHelper.types.js";
import { createKlineWriter } from "../database/klineWriter.js";
import { createAppHarness, waitUntil } from "./appHarness.testHelper.js";
import type { AppHarness } from "./appHarness.testHelper.types.js";
import type { CreateCommandsHarnessArgs, FakeBotDatabaseState } from "./oiParserApp.commands.testHelper.types.js";
import { AddressPauseReasonEnum } from "../shared/oiParser.types.js";
import { buildPollStepList, createScriptedExchange } from "./scriptedExchange.testHelper.js";
import { createFakeAddressPauseStore, createFakeKlineWriter, createGate } from "./stubParts.testHelper.js";
import type { FakeAddressPauseStore, FakeKlineWriter } from "./stubParts.testHelper.types.js";

vi.mock("../database/klineWriter.js", () => ({ createKlineWriter: vi.fn() }));
vi.mock("../health/diskSpace.js", () => ({ readDiskFreePercent: vi.fn(() => Promise.resolve(90)) }));

const ADDRESS_A = "10.5.0.1";
const ADDRESS_B = "10.5.0.2";
const SYMBOL_LIST = ["AAAUSDT", "BBBUSDT"];
const OWN_CHAT_ID = "1";
const FOREIGN_CHAT_ID = "2";
const TELEGRAM = { botToken: "123456:ABC-def_1", chatIdList: [OWN_CHAT_ID] };
const DATABASE_URL = "postgres://oi_test:oi_test@127.0.0.1:1/oi_test";
const WAIT_MS = 5000;
const ERROR_LEVEL = 50;
const STARTED_MESSAGE_PATTERN = /^\[oi-parser-binance\] \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\nStarted/;
const SERVER_AHEAD_MS = 10 * 60_000;

function readLineList(text: string | undefined, expectation: LayoutExpectation = {}): string[] {
  expectValidLayout(text ?? "", expectation);

  return readPlainText(text ?? "")
    .split("\n")
    .filter((line) => line.length > 0);
}

function createFakeBotDatabase(): FakeBotDatabaseState {
  const createdUrlList: string[] = [];
  const readServerTimeMs = vi.fn(() => Promise.resolve(Date.now() + SERVER_AHEAD_MS));
  const readCoverage = vi.fn(() =>
    Promise.resolve({ minuteCountBySymbol: { AAAUSDT: 60, BBBUSDT: 60 }, lastMinuteSymbolCount: 2 }),
  );
  const close = vi.fn(() => Promise.resolve());

  return {
    database: {
      readServerTimeMs,
      readCoverage,
      readLastTimeBySymbol: () =>
        Promise.resolve({
          AAAUSDT: Date.now() + SERVER_AHEAD_MS - 5000,
          BBBUSDT: Date.now() + SERVER_AHEAD_MS - 9000,
        }),
      close,
    },
    readServerTimeMs,
    readCoverage,
    close,
    createdUrlList,
  };
}

describe("oi parser app: Telegram commands", () => {
  let fake: FakeTelegram;
  let botDatabase: FakeBotDatabaseState;
  let writer: FakeKlineWriter;
  let pauseStore: FakeAddressPauseStore;
  let harness: AppHarness;

  function createHarness(overrides: CreateCommandsHarnessArgs): AppHarness {
    return createAppHarness({
      databaseUrl: DATABASE_URL,
      createAddressPauseStore: () => pauseStore,
      createBotDatabase: (args) => {
        botDatabase.createdUrlList.push(args.databaseUrl);

        return botDatabase.database;
      },
      exchange: createScriptedExchange({
        symbolList: SYMBOL_LIST,
        pollStepListBySymbol: {
          AAAUSDT: buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] }),
          BBBUSDT: buildPollStepList({ baseTime: Date.now(), openInterestList: [1, 2, 3] }),
        },
      }),
      sourceAddressList: [ADDRESS_A, ADDRESS_B],
      interfaceAddressList: [ADDRESS_A, ADDRESS_B],
      telegram: overrides.isTelegramConfigured ? TELEGRAM : undefined,
      isAlertSentByTelegramBot: overrides.isAlertSentByTelegramBot,
    });
  }

  async function deliver(update: Record<string, unknown>): Promise<void> {
    const pollCountBefore = fake.countCalls("getUpdates");

    fake.enqueueUpdate(update);
    await waitUntil({
      isReady: () => fake.countCalls("getUpdates") > pollCountBefore,
      timeoutMs: WAIT_MS,
      description: "the update is handled",
    });
  }

  async function waitForPolling(): Promise<void> {
    await waitUntil({
      isReady: () => fake.countCalls("getUpdates") >= 1,
      timeoutMs: WAIT_MS,
      description: "polling has started",
    });
  }

  beforeEach(() => {
    fake = installFakeTelegram();
    botDatabase = createFakeBotDatabase();
    writer = createFakeKlineWriter();
    pauseStore = createFakeAddressPauseStore();
    vi.mocked(createKlineWriter).mockReturnValue(writer);
  });

  afterEach(async () => {
    await harness.dispose();
    fake.restore();
    vi.useRealTimers();
  });

  it("answers a command from a listed chat with the status, and stays silent for another chat", async () => {
    harness = createHarness({ isTelegramConfigured: true });

    await harness.app.start();
    await waitForPolling();
    await deliver(createTextUpdate({ chatId: FOREIGN_CHAT_ID, text: "/status" }, 1));

    expect(fake.getSentMessageList()).toEqual([]);

    await deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 2));

    const messageList = fake.getSentMessageList();
    const lineList = readLineList(messageList[0]?.text);

    expect(messageList).toHaveLength(1);
    expect(messageList[0]?.chatId).toBe(OWN_CHAT_ID);
    expect(messageList[0]?.parseMode).toBe("MarkdownV2");
    expect(lineList[0]).toBe("🟢 STATUS — OK");
    expect(lineList[1]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
    expect(lineList).toContain("Version           test");
    expect(lineList.some((line) => /^Uptime +\d+ s$/.test(line))).toBe(true);
    expect(lineList).toContain("In list           2");
    expect(lineList).toContain("Full last minute  2");
    expect(lineList).toContain("With gaps, 1 h    0");
    expect(botDatabase.createdUrlList).toEqual([DATABASE_URL]);
  });

  it("counts the uptime from the start of the application", async () => {
    const startTimeMs = Date.UTC(2026, 10, 29, 12, 0, 10);
    const gate = createGate();

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(startTimeMs);
    writer.verifyGate = gate.promise;
    harness = createHarness({ isTelegramConfigured: true });

    const startPromise = harness.app.start();

    vi.setSystemTime(startTimeMs + 90_000);
    gate.open();
    await startPromise;
    await waitForPolling();
    await deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));

    const lineList = readLineList(fake.getSentMessageList()[0]?.text);

    expect(fake.getSentMessageList()[0]?.parseMode).toBe("MarkdownV2");
    expect(lineList).toContain("Version           test");
    expect(lineList).toContain("Uptime            1 min 30 s");
  });

  it("sends the alerts and answers the commands through one bot", async () => {
    harness = createHarness({ isTelegramConfigured: true, isAlertSentByTelegramBot: true });

    await harness.app.start();
    await waitForPolling();
    await waitUntil({
      isReady: () => fake.getSentMessageList().some((message) => STARTED_MESSAGE_PATTERN.test(message.text)),
      timeoutMs: WAIT_MS,
      description: "the start alert is sent by the bot",
    });
    await deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));

    const messageList = fake.getSentMessageList();
    const readClientOfFirstCall = (method: string): unknown =>
      fake.callApi.mock.contexts[fake.callList.findIndex((call) => call.method === method)];

    expect(messageList.every((message) => message.chatId === OWN_CHAT_ID)).toBe(true);
    expect(messageList.some((message) => readPlainText(message.text).startsWith("🟢 STATUS"))).toBe(true);
    expect(readClientOfFirstCall("sendMessage")).toBe(readClientOfFirstCall("getUpdates"));
    expect(fake.countCalls("getMe")).toBe(1);
  });

  it("shows the problems of the health monitor in /problems and in the verdict of /status", async () => {
    pauseStore.storedPauseList = [
      {
        sourceAddress: ADDRESS_A,
        pausedUntil: Date.now() + 600_000,
        reason: AddressPauseReasonEnum.RateLimited,
      },
    ];
    harness = createHarness({ isTelegramConfigured: true });

    await harness.app.start();
    await waitForPolling();
    await deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/problems" }, 1));
    await deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 2));

    const [problemsMessage, statusMessage] = fake.getSentMessageList();

    const problemsLineList = readLineList(problemsMessage?.text, { hasFreeText: true });
    const statusLineList = readLineList(statusMessage?.text);

    expect(problemsMessage?.parseMode).toBe("MarkdownV2");
    expect(statusMessage?.parseMode).toBe("MarkdownV2");
    expect(problemsLineList[0]).toBe("🔴 PROBLEMS — 1 active");
    expect(problemsLineList).toContain("1. Address 10.5.0.1 paused");
    expect(problemsLineList.some((line) => line.includes("since "))).toBe(true);
    expect(problemsLineList).toContain("Recent events");
    expect(statusLineList[0]).toBe("🔴 STATUS — 1 PROBLEM");
    expect(statusLineList).toContain("Active problems");
    expect(statusLineList.some((line) => line.startsWith("• Address 10.5.0.1 paused — "))).toBe(true);
  });

  it("shows the database failure in the answer and keeps working", async () => {
    botDatabase.readServerTimeMs.mockRejectedValue(new Error("connect failed postgres://u:secretPassword9@h/db"));
    harness = createHarness({ isTelegramConfigured: true });

    await harness.app.start();
    await waitForPolling();
    await deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));

    const text = fake.getSentMessageList()[0]?.text ?? "";

    expect(fake.getSentMessageList()[0]?.parseMode).toBe("MarkdownV2");
    expect(readLineList(text)).toContain("⚠️ Database unavailable: connect failed postgres://***");
    expect(text).not.toContain("secretPassword9");
  });

  it("starts the bot only after the application start is complete, and does not wait for the bot", async () => {
    const gate = createGate();

    writer.verifyGate = gate.promise;
    harness = createHarness({ isTelegramConfigured: true });

    const startPromise = harness.app.start();

    await new Promise<void>((resolve) => setTimeout(resolve, 100));

    expect(fake.callList).toEqual([]);
    expect(botDatabase.createdUrlList).toEqual([]);

    const release = fake.holdNext("getMe");

    gate.open();
    await startPromise;
    await waitUntil({
      isReady: () => fake.countCalls("getMe") === 1,
      timeoutMs: WAIT_MS,
      description: "the bot asks for its identity",
    });

    expect(fake.countCalls("getUpdates")).toBe(0);

    release();
    await waitForPolling();
  });

  it("does not start the bot without the Telegram settings", async () => {
    harness = createHarness({ isTelegramConfigured: false });

    await harness.app.start();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));

    expect(fake.callList).toEqual([]);
    expect(botDatabase.createdUrlList).toEqual([]);
  });

  it("does not create the bot when the stop comes while the application is still starting", async () => {
    const gate = createGate();

    writer.verifyGate = gate.promise;
    harness = createHarness({ isTelegramConfigured: true });

    const startPromise = harness.app.start();
    const stopPromise = harness.app.stop();

    gate.open();
    await startPromise;
    await stopPromise;

    expect(fake.callList).toEqual([]);
    expect(botDatabase.createdUrlList).toEqual([]);
  });

  it("stops polling and closes the connection of the bot on stop, quickly", async () => {
    harness = createHarness({ isTelegramConfigured: true });

    await harness.app.start();
    await waitForPolling();

    const startedAtMs = performance.now();

    await harness.app.stop();

    expect(performance.now() - startedAtMs).toBeLessThan(2000);
    expect(botDatabase.close).toHaveBeenCalledTimes(1);

    const pollCountAfterStop = fake.countCalls("getUpdates");

    fake.enqueueUpdate(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
    await new Promise<void>((resolve) => setTimeout(resolve, 100));

    expect(fake.countCalls("getUpdates")).toBe(pollCountAfterStop);
    expect(fake.getSentMessageList()).toEqual([]);
  });

  it("logs a polling failure of the bot as an error, sends no alert about it and keeps the application running", async () => {
    fake.failNext("getUpdates", createUnauthorizedError());
    harness = createHarness({ isTelegramConfigured: true });

    await harness.app.start();
    await waitUntil({
      isReady: () =>
        harness.memoryLogger.recordList.some(
          (record) => record.level === ERROR_LEVEL && record.msg.startsWith("Telegram bot polling failed"),
        ),
      timeoutMs: WAIT_MS,
      description: "the polling failure is logged",
    });

    expect(harness.alertTextList.some((text) => text.includes("Telegram"))).toBe(false);
    expect(harness.alertTextList.some((text) => text.includes("Started"))).toBe(true);
    await expect(harness.app.stop()).resolves.toBeUndefined();
  });
});
