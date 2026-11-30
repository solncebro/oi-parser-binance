import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BotReportEnum } from "./bot.types.js";
import {
  createCommandBotHarness,
  FOREIGN_CHAT_ID,
  GROUP_CHAT_ID,
  OWN_CHAT_ID,
  TELEGRAM_TOKEN,
  waitUntil,
} from "./commandBot.testHelper.js";
import type { CommandBotHarness } from "./commandBot.testHelper.types.js";
import { createCallbackUpdate, createTelegramError, createTextUpdate } from "./fakeTelegram.testHelper.js";

describe("command bot", () => {
  let harness: CommandBotHarness;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 10, 29, 12, 0, 0));
    harness = createCommandBotHarness();
  });

  afterEach(async () => {
    await harness.dispose();
  });

  describe("start", () => {
    it("registers exactly the five commands in the Telegram menu, without /start", async () => {
      await harness.startAndWaitForPolling();

      const call = harness.fake.callList.find((entry) => entry.method === "setMyCommands");

      expect(call?.payload.commands).toEqual([
        { command: "status", description: "Short state" },
        { command: "gaps", description: "Coins with gaps (last hour)" },
        { command: "lag", description: "Most lagging coins now" },
        { command: "problems", description: "Active problems and recent events" },
        { command: "menu", description: "Show buttons" },
      ]);
    });

    it("drops the messages that piled up and polls only for messages and button presses", async () => {
      await harness.startAndWaitForPolling();

      const deleteCall = harness.fake.callList.find((entry) => entry.method === "deleteWebhook");
      const pollCall = harness.fake.callList.find((entry) => entry.method === "getUpdates");

      expect(deleteCall?.payload.drop_pending_updates).toBe(true);
      expect(pollCall?.payload.allowed_updates).toEqual(["message", "callback_query"]);
    });

    it("does nothing a second time", async () => {
      await harness.startAndWaitForPolling();
      harness.bot.start();

      expect(harness.fake.countCalls("getMe")).toBe(1);
    });
  });

  describe("access", () => {
    it("answers a command from a listed chat with the text of the report", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));

      expect(harness.build).toHaveBeenCalledWith(BotReportEnum.Status);
      expect(harness.fake.getSentMessageList()).toEqual([
        { chatId: OWN_CHAT_ID, text: "reply:status", replyMarkup: undefined },
      ]);
    });

    it("answers a listed group chat whose number is negative", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: GROUP_CHAT_ID, text: "/lag" }, 1));

      expect(harness.fake.getSentMessageList().map((message) => message.chatId)).toEqual([GROUP_CHAT_ID]);
    });

    it("stays silent for a chat outside the list and writes one debug record", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: FOREIGN_CHAT_ID, text: "/status" }, 1));
      await harness.deliver(createTextUpdate({ chatId: FOREIGN_CHAT_ID, text: "/menu" }, 2));
      await harness.deliver(createTextUpdate({ chatId: FOREIGN_CHAT_ID, text: "/start" }, 3));
      await harness.deliver(createCallbackUpdate({ chatId: FOREIGN_CHAT_ID, data: "report:status" }, 4));

      expect(harness.build).not.toHaveBeenCalled();
      expect(harness.fake.getSentMessageList()).toEqual([]);
      expect(harness.fake.countCalls("answerCallbackQuery")).toBe(0);
      expect(
        harness.memoryLogger.recordList.filter((record) => record.chatId === FOREIGN_CHAT_ID && record.level === 20),
      ).toHaveLength(4);
    });

    it("compares the chat number as text: a chat 11 is not chat 111", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: "11", text: "/status" }, 1));

      expect(harness.fake.getSentMessageList()).toEqual([]);
    });

    it("answers nobody when the list of chats is empty", async () => {
      await harness.dispose();
      harness = createCommandBotHarness({ chatIdList: [] });
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));

      expect(harness.fake.getSentMessageList()).toEqual([]);
    });

    it("ignores ordinary text and unknown commands", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "hello" }, 1));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/unknown" }, 2));

      expect(harness.fake.getSentMessageList()).toEqual([]);
    });

    it("answers every report command with its own report", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/gaps" }, 2));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/lag" }, 3));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/problems" }, 4));

      expect(harness.fake.getSentMessageList().map((message) => message.text)).toEqual([
        "reply:status",
        "reply:gaps",
        "reply:lag",
        "reply:problems",
      ]);
    });
  });

  describe("rate limit", () => {
    it("answers a command once in two seconds in one chat", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
      vi.setSystemTime(Date.UTC(2026, 10, 29, 12, 0, 1, 999));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 2));

      expect(harness.fake.getSentMessageList()).toHaveLength(1);
      expect(harness.build).toHaveBeenCalledTimes(1);

      vi.setSystemTime(Date.UTC(2026, 10, 29, 12, 0, 2, 0));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 3));

      expect(harness.fake.getSentMessageList()).toHaveLength(2);
    });

    it("counts each chat and each command separately", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
      await harness.deliver(createTextUpdate({ chatId: GROUP_CHAT_ID, text: "/status" }, 2));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/gaps" }, 3));

      expect(harness.fake.getSentMessageList()).toHaveLength(3);
    });

    it("counts a button press as the same command, but still confirms the press", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
      await harness.deliver(createCallbackUpdate({ chatId: OWN_CHAT_ID, data: "report:status" }, 2));

      expect(harness.fake.getSentMessageList()).toHaveLength(1);
      expect(harness.fake.countCalls("answerCallbackQuery")).toBe(1);
    });

    it("limits the menu too", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/menu" }, 1));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/menu" }, 2));

      expect(harness.fake.getSentMessageList()).toHaveLength(1);
    });
  });

  describe("menu and buttons", () => {
    const EXPECTED_KEYBOARD = {
      inline_keyboard: [
        [
          expect.objectContaining({ text: "Status", callback_data: "report:status" }) as unknown,
          expect.objectContaining({ text: "Gaps", callback_data: "report:gaps" }) as unknown,
          expect.objectContaining({ text: "Lag", callback_data: "report:lag" }) as unknown,
          expect.objectContaining({ text: "Problems", callback_data: "report:problems" }) as unknown,
        ],
      ],
    };

    it("sends the choice with four buttons on /menu", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/menu" }, 1));

      expect(harness.fake.getSentMessageList()).toEqual([
        { chatId: OWN_CHAT_ID, text: "Choose a report:", replyMarkup: EXPECTED_KEYBOARD },
      ]);
      expect(harness.build).not.toHaveBeenCalled();
    });

    it("sends the same choice on /start", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/start" }, 1));

      expect(harness.fake.getSentMessageList()).toEqual([
        { chatId: OWN_CHAT_ID, text: "Choose a report:", replyMarkup: EXPECTED_KEYBOARD },
      ]);
    });

    it("answers a button press with the report of the command and confirms the press", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createCallbackUpdate({ chatId: OWN_CHAT_ID, data: "report:gaps" }, 1));

      expect(harness.fake.countCalls("answerCallbackQuery")).toBe(1);
      expect(harness.build).toHaveBeenCalledWith(BotReportEnum.Gaps);
      expect(harness.fake.getSentMessageList()).toEqual([
        { chatId: OWN_CHAT_ID, text: "reply:gaps", replyMarkup: undefined },
      ]);
    });

    it("confirms a press with unknown data and sends nothing", async () => {
      await harness.startAndWaitForPolling();
      await harness.deliver(createCallbackUpdate({ chatId: OWN_CHAT_ID, data: "report:bogus" }, 1));
      await harness.deliver(createCallbackUpdate({ chatId: OWN_CHAT_ID, data: "other:status" }, 2));

      expect(harness.fake.countCalls("answerCallbackQuery")).toBe(2);
      expect(harness.fake.getSentMessageList()).toEqual([]);
    });

    it("still answers the report when the confirmation of the press fails", async () => {
      await harness.startAndWaitForPolling();
      harness.fake.failNext("answerCallbackQuery", new Error("query is too old"));
      await harness.deliver(createCallbackUpdate({ chatId: OWN_CHAT_ID, data: "report:lag" }, 1));

      expect(harness.fake.getSentMessageList().map((message) => message.text)).toEqual(["reply:lag"]);
    });
  });

  describe("errors", () => {
    it("answers Failed with a safe text when the report fails, and keeps working", async () => {
      await harness.startAndWaitForPolling();
      harness.build.mockRejectedValueOnce(new Error("boom postgres://user:secretPassword9@127.0.0.1:5432/oi"));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/gaps" }, 2));

      const textList = harness.fake.getSentMessageList().map((message) => message.text);

      expect(textList).toEqual(["Failed: boom postgres://***", "reply:gaps"]);
      expect(JSON.stringify(harness.memoryLogger.recordList)).not.toContain("secretPassword9");
    });

    it("cuts the text of the failure to 200 characters", async () => {
      await harness.startAndWaitForPolling();
      harness.build.mockRejectedValueOnce(new Error("x".repeat(500)));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));

      expect(harness.fake.getSentMessageList()[0]?.text).toBe(`Failed: ${"x".repeat(200)}`);
    });

    it("survives a failed reply and answers the next command", async () => {
      await harness.startAndWaitForPolling();
      harness.fake.failNext("sendMessage", createTelegramError(400, "Bad Request: chat not found"));
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
      await harness.deliver(createTextUpdate({ chatId: GROUP_CHAT_ID, text: "/status" }, 2));

      expect(harness.memoryLogger.recordList.some((record) => record.msg === "Telegram reply failed")).toBe(true);
      expect(harness.fake.getSentMessageList().map((message) => message.chatId)).toEqual([OWN_CHAT_ID, GROUP_CHAT_ID]);
    });
  });

  describe("errors of the bot", () => {
    const ERROR_LEVEL = 50;

    function listErrorMessageList(): string[] {
      return harness.memoryLogger.recordList
        .filter((record) => record.level === ERROR_LEVEL)
        .map((record) => record.msg);
    }

    it("logs an answer of Telegram that ends polling as one error, sends no alert and brings polling back after the delay", async () => {
      harness.fake.failNext("getUpdates", createTelegramError(401, "Unauthorized"));
      harness.bot.start();
      await waitUntil({
        isReady: () => harness.fake.countCalls("deleteWebhook") === 2,
        description: "polling relaunched",
      });
      await harness.deliver(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));

      expect(listErrorMessageList()).toEqual(["Telegram bot polling failed, a background relaunch will be scheduled"]);
      expect(harness.fake.getSentMessageList().map((message) => message.text)).toEqual(["reply:status"]);
      expect(harness.fake.countCalls("getMe")).toBe(1);
    });

    it("logs a failure of another kind with the bot token hidden and tries again after the delay", async () => {
      harness.fake.failNext(
        "getMe",
        new Error(
          `request to https://api.telegram.org/bot${TELEGRAM_TOKEN}/getMe failed, reason: connect ECONNREFUSED`,
        ),
      );
      harness.bot.start();
      await waitUntil({ isReady: () => harness.fake.countCalls("getUpdates") >= 1, description: "polling started" });

      expect(harness.fake.countCalls("getMe")).toBe(2);
      expect(listErrorMessageList()).toEqual(["Telegram bot polling failed, a background relaunch will be scheduled"]);

      const failureRecord = harness.memoryLogger.recordList.find((record) => record.level === ERROR_LEVEL);

      expect(failureRecord?.errorText).toBe(
        "request to https://api.telegram.org/bot***/getMe failed, reason: connect ECONNREFUSED",
      );
      expect(JSON.stringify(harness.memoryLogger.recordList)).not.toContain(TELEGRAM_TOKEN);
    });

    it("treats a failure to set the menu as a failed start and repeats the start after the delay", async () => {
      harness.fake.failNext("setMyCommands", createTelegramError(401, "Unauthorized"));
      harness.bot.start();
      await waitUntil({ isReady: () => harness.fake.countCalls("getUpdates") >= 1, description: "polling started" });

      expect(harness.fake.countCalls("setMyCommands")).toBe(2);
      expect(listErrorMessageList()).toEqual(["Telegram bot start attempt failed, retrying in 0 s"]);
    });
  });

  describe("lifecycle", () => {
    it("stops without a start and does not start afterwards", async () => {
      await harness.bot.stop();
      harness.bot.start();

      expect(harness.fake.callList).toEqual([]);
    });

    it("stops polling quickly and quietly", async () => {
      await harness.startAndWaitForPolling();

      const startedAtMs = performance.now();

      await harness.bot.stop();

      expect(performance.now() - startedAtMs).toBeLessThan(1000);
      expect(harness.fake.countPollEndCalls()).toBe(1);
      expect(harness.memoryLogger.recordList.filter((record) => record.level >= 40)).toEqual([]);
    });

    it("can be stopped twice", async () => {
      await harness.startAndWaitForPolling();
      await harness.bot.stop();
      await harness.bot.stop();
    });

    it("stops polling that would begin after the stop request, when the stop comes during the start", async () => {
      const release = harness.fake.holdNext("getMe");

      harness.bot.start();
      await waitUntil({ isReady: () => harness.fake.countCalls("getMe") === 1, description: "getMe called" });

      const stopPromise = harness.bot.stop();

      release();
      await stopPromise;
      await new Promise<void>((resolve) => setTimeout(resolve, 150));

      expect(harness.fake.countCalls("getUpdates")).toBe(0);
      expect(harness.fake.countPollEndCalls()).toBe(0);
    });

    it("waits no longer than three seconds for a start that is still running, and does not poll when it ends later", async () => {
      const release = harness.fake.holdNext("getMe");

      harness.bot.start();
      await waitUntil({ isReady: () => harness.fake.countCalls("getMe") === 1, description: "getMe called" });

      const stopStartedAtMs = performance.now();

      await harness.bot.stop();

      expect(performance.now() - stopStartedAtMs).toBeLessThan(3500);

      await new Promise<void>((resolve) => setTimeout(resolve, 6000 - (performance.now() - stopStartedAtMs)));
      release();
      await new Promise<void>((resolve) => setTimeout(resolve, 300));

      expect(harness.fake.countCalls("getUpdates")).toBe(0);
      expect(harness.fake.countPollEndCalls()).toBe(0);
      expect(harness.memoryLogger.recordList.filter((record) => record.level >= 40)).toEqual([]);
    }, 20_000);

    it("can be stopped twice while the start is still running", async () => {
      const release = harness.fake.holdNext("getMe");

      harness.bot.start();
      await waitUntil({ isReady: () => harness.fake.countCalls("getMe") === 1, description: "getMe called" });

      const firstStop = harness.bot.stop();
      const secondStop = harness.bot.stop();

      release();
      await Promise.all([firstStop, secondStop]);
      await new Promise<void>((resolve) => setTimeout(resolve, 100));

      expect(harness.fake.countCalls("getUpdates")).toBe(0);
    });

    it("ignores an error that comes after the stop request", async () => {
      const release = harness.fake.holdNext("getMe");

      harness.fake.failNext("getMe", createTelegramError(500, "Internal Server Error"));
      harness.bot.start();
      await waitUntil({ isReady: () => harness.fake.countCalls("getMe") === 1, description: "getMe called" });

      const stopPromise = harness.bot.stop();

      release();
      await stopPromise;
      await new Promise<void>((resolve) => setTimeout(resolve, 100));

      expect(harness.memoryLogger.recordList.filter((record) => record.level >= 50)).toEqual([]);
    });

    it("does not start polling when the stop comes while the menu is being set", async () => {
      const release = harness.fake.holdNext("setMyCommands");

      harness.bot.start();
      await waitUntil({
        isReady: () => harness.fake.countCalls("setMyCommands") === 1,
        description: "setMyCommands called",
      });

      const stopPromise = harness.bot.stop();

      release();
      await stopPromise;

      expect(harness.fake.countCalls("getMe")).toBe(0);
      expect(harness.fake.countCalls("getUpdates")).toBe(0);
    });
  });
});
