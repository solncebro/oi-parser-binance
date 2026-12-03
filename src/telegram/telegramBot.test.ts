import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCommandBot } from "../bot/commandBot.js";
import type { CommandBot } from "../bot/commandBot.types.js";
import { waitUntil } from "../bot/commandBot.testHelper.js";
import { createTelegramError, createTextUpdate, installFakeTelegram } from "../bot/fakeTelegram.testHelper.js";
import type { FakeTelegram } from "../bot/fakeTelegram.testHelper.types.js";
import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import type { MemoryLogger } from "../health/memoryLogger.testHelper.types.js";
import { createAlertSender } from "./alertSender.js";
import { ChatDeliveryError } from "./chatDeliveryError.js";
import { createTelegramBot } from "./telegramBot.js";
import type { TelegramBot } from "./telegramBot.types.js";

const TOKEN = "123456:ABC-def_1";
const OWN_CHAT_ID = "111";
const GROUP_CHAT_ID = "-100222";
const CHAT_ID_LIST = [OWN_CHAT_ID, GROUP_CHAT_ID];
const ERROR_LEVEL = 50;
const HEADER_PATTERN = /^\[oi-parser-binance\] \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\n/;

describe("telegram bot", () => {
  let fake: FakeTelegram;
  let memoryLogger: MemoryLogger;
  let bot: TelegramBot;
  const build = vi.fn((report: string): Promise<string> => Promise.resolve(`reply:${report}`));

  function startBot(): void {
    bot.start(createCommandBot({ chatIdList: CHAT_ID_LIST, reports: { build }, logger: memoryLogger.logger }));
  }

  function readClientOfFirstCall(method: string): unknown {
    return fake.callApi.mock.contexts[fake.callList.findIndex((call) => call.method === method)];
  }

  async function waitForPolling(): Promise<void> {
    await waitUntil({ isReady: () => fake.countCalls("getUpdates") >= 1, description: "polling has started" });
  }

  beforeEach(() => {
    fake = installFakeTelegram();
    memoryLogger = createMemoryLogger();
    bot = createTelegramBot({
      telegram: { botToken: TOKEN, chatIdList: CHAT_ID_LIST },
      logger: memoryLogger.logger,
      startRetryDelayMs: 100,
    });
  });

  afterEach(async () => {
    await bot.stop();
    fake.restore();
    build.mockClear();
  });

  describe("one bot for alerts and commands", () => {
    it("sends the alert and polls for commands through the same bot, which asks for its identity once", async () => {
      const sender = createAlertSender({ transport: bot, logger: memoryLogger.logger });

      startBot();
      await waitForPolling();
      sender.sendAlert({ key: "disk", text: "Disk is nearly full", minRepeatIntervalMs: 0 });
      await sender.drain();

      const pollCountBefore = fake.countCalls("getUpdates");

      fake.enqueueUpdate(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
      await waitUntil({
        isReady: () => fake.countCalls("getUpdates") > pollCountBefore,
        description: "the command is handled",
      });

      expect(
        fake.getSentMessageList().map((message) => `${message.chatId}: ${message.text.replace(HEADER_PATTERN, "")}`),
      ).toEqual([
        `${OWN_CHAT_ID}: Disk is nearly full`,
        `${GROUP_CHAT_ID}: Disk is nearly full`,
        `${OWN_CHAT_ID}: reply:status`,
      ]);
      expect(readClientOfFirstCall("sendMessage")).toBe(readClientOfFirstCall("getUpdates"));
      expect(readClientOfFirstCall("setMyCommands")).toBe(readClientOfFirstCall("getUpdates"));
      expect(fake.countCalls("getMe")).toBe(1);
    });

    it("delivers alerts through the bot that has not started polling and does not start it", async () => {
      const sender = createAlertSender({ transport: bot, logger: memoryLogger.logger });

      sender.sendAlert({ key: "disk", text: "Disk is nearly full", minRepeatIntervalMs: 0 });
      await sender.drain();

      expect(fake.countCalls("sendMessage")).toBe(2);
      expect(fake.countCalls("getMe")).toBe(0);
      expect(fake.countCalls("getUpdates")).toBe(0);
    });
  });

  describe("sending", () => {
    it("sends the text to every chat and reports the chats that failed, without the bot key", async () => {
      fake.failNext("sendMessage", new Error(`request to https://api.telegram.org/bot${TOKEN}/sendMessage failed`));

      const failure = await bot.sendText("hello").then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(ChatDeliveryError);
      expect((failure as ChatDeliveryError).failedChatIdList).toEqual([OWN_CHAT_ID]);
      expect((failure as ChatDeliveryError).deliveredChatCount).toBe(1);
      expect((failure as Error).message).toBe(
        `Failed to send to 1 of 2 chats: chat ${OWN_CHAT_ID}: request to https://api.telegram.org/bot***/sendMessage failed`,
      );
      expect(fake.getSentMessageList().map((message) => message.chatId)).toEqual([OWN_CHAT_ID, GROUP_CHAT_ID]);
    });
  });

  describe("start", () => {
    it("returns at once while the network phase of the start is still waiting", async () => {
      const release = fake.holdNext("setMyCommands");

      startBot();

      expect(fake.countCalls("getUpdates")).toBe(0);

      await waitUntil({ isReady: () => fake.countCalls("setMyCommands") === 1, description: "menu is being set" });
      release();
      await waitForPolling();
    });

    it("does nothing a second time", async () => {
      startBot();
      await waitForPolling();
      startBot();
      await new Promise<void>((resolve) => setTimeout(resolve, 150));

      expect(fake.countCalls("setMyCommands")).toBe(1);
      expect(fake.countCalls("getMe")).toBe(1);
    });

    it("does not start after the stop", async () => {
      await bot.stop();
      startBot();
      await new Promise<void>((resolve) => setTimeout(resolve, 150));

      expect(fake.callList).toEqual([]);
    });
  });

  describe("stop", () => {
    it("leaves no polling when the launch was late: the stop comes while the identity is still requested", async () => {
      const release = fake.holdNext("getMe");

      startBot();
      await waitUntil({ isReady: () => fake.countCalls("getMe") === 1, description: "getMe called" });

      const stopPromise = bot.stop();

      release();
      await stopPromise;
      await new Promise<void>((resolve) => setTimeout(resolve, 150));

      expect(fake.countCalls("getUpdates")).toBe(0);
      expect(memoryLogger.recordList.filter((record) => record.level >= ERROR_LEVEL)).toEqual([]);
    });

    it("stops the polling that begins after the stop request, when the stop comes while the webhook is being removed", async () => {
      const release = fake.holdNext("deleteWebhook");

      startBot();
      await waitUntil({ isReady: () => fake.countCalls("deleteWebhook") === 1, description: "deleteWebhook called" });

      const stopPromise = bot.stop();

      release();
      await stopPromise;

      expect(fake.countPollEndCalls()).toBe(1);

      const pollCountAfterStop = fake.countCalls("getUpdates");

      fake.enqueueUpdate(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
      await new Promise<void>((resolve) => setTimeout(resolve, 150));

      expect(fake.countCalls("getUpdates")).toBe(pollCountAfterStop);
      expect(fake.getSentMessageList()).toEqual([]);
    });

    it("returns within about three seconds when the start hangs, and does not poll when it ends later", async () => {
      const release = fake.holdNext("getMe");

      startBot();
      await waitUntil({ isReady: () => fake.countCalls("getMe") === 1, description: "getMe called" });

      const stopStartedAtMs = performance.now();

      await bot.stop();

      expect(performance.now() - stopStartedAtMs).toBeLessThan(3500);

      release();
      await new Promise<void>((resolve) => setTimeout(resolve, 300));

      expect(fake.countCalls("getUpdates")).toBe(0);
      expect(memoryLogger.recordList.filter((record) => record.level >= ERROR_LEVEL)).toEqual([]);
    }, 10_000);

    it("stops the relaunched polling when the stop comes while the webhook is removed during a relaunch", async () => {
      startBot();
      await waitForPolling();
      fake.failNext("getUpdates", createTelegramError(409, "Conflict"));
      await waitUntil({ isReady: () => fake.countCalls("deleteWebhook") === 1, description: "first webhook removal" });

      const release = fake.holdNext("deleteWebhook");

      await waitUntil({
        isReady: () => fake.countCalls("deleteWebhook") === 2,
        description: "relaunch removes webhook",
      });
      await bot.stop();
      release();
      await new Promise<void>((resolve) => setTimeout(resolve, 200));

      const pollCountAfterStop = fake.countCalls("getUpdates");
      const sentCountAfterStop = fake.getSentMessageList().length;

      fake.enqueueUpdate(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/gaps" }, 2));
      await new Promise<void>((resolve) => setTimeout(resolve, 200));

      expect(fake.countCalls("getUpdates")).toBe(pollCountAfterStop);
      expect(fake.getSentMessageList().length).toBe(sentCountAfterStop);
    }, 10_000);

    it("keeps a single polling loop after a command handler throws", async () => {
      const throwingCommandBot: CommandBot = {
        startHandler: () => Promise.resolve(),
        callbackQueryHandler: () => Promise.resolve(),
        commandConfigList: [
          {
            command: "status",
            description: "Short state",
            handler: () => Promise.reject(new Error("handler broke")),
          },
          {
            command: "gaps",
            description: "Coins with gaps",
            handler: async (context) => {
              await context.reply("gaps reply");
            },
          },
        ],
      };

      bot.start(throwingCommandBot);
      await waitForPolling();
      fake.enqueueUpdate(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/status" }, 1));
      await waitUntil({
        isReady: () => memoryLogger.recordList.some((record) => record.level === ERROR_LEVEL),
        description: "the handler failure is logged",
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 400));

      expect(fake.countCalls("deleteWebhook")).toBe(1);

      fake.enqueueUpdate(createTextUpdate({ chatId: OWN_CHAT_ID, text: "/gaps" }, 2));
      await waitUntil({ isReady: () => fake.getSentMessageList().length >= 1, description: "reply is sent" });
      await new Promise<void>((resolve) => setTimeout(resolve, 200));

      expect(fake.getSentMessageList().map((message) => message.text)).toEqual(["gaps reply"]);
    }, 10_000);

    it("does not relaunch polling after the stop even when a failure had scheduled a relaunch", async () => {
      fake.failNext("getMe", new Error("down"));
      startBot();
      await waitUntil({
        isReady: () => memoryLogger.recordList.some((record) => record.level === ERROR_LEVEL),
        description: "the failure is logged",
      });
      await bot.stop();
      await new Promise<void>((resolve) => setTimeout(resolve, 300));

      expect(fake.countCalls("getMe")).toBe(1);
      expect(fake.countCalls("getUpdates")).toBe(0);
    });
  });
});
