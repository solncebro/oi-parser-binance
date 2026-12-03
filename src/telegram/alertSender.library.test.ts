import { Telegraf } from "@solncebro/telegram-engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { formatUtcTimestamp } from "../shared/time.js";
import { createAlertSender } from "./alertSender.js";
import type { TelegramApiCall } from "./alertSender.library.testHelper.types.js";
import { installTelegramApiSpy } from "./alertSender.library.testHelper.js";
import { createTelegramBot } from "./telegramBot.js";

const TELEGRAM = { botToken: "123456:ABC-def_1", chatIdList: ["111", "222", "333"] };
const ERROR_LEVEL = 50;
const BASE_TIME = 1_795_850_000_000;
const HEADER = `[oi-parser-binance] ${formatUtcTimestamp(BASE_TIME)}\n`;

describe("createAlertSender over the telegram bot with the real telegram library", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(BASE_TIME);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("sends one plain text message to every recipient and calls nothing else", async () => {
    const apiCallList: TelegramApiCall[] = [];

    installTelegramApiSpy({ apiCallList, failingChatIdList: [] });

    const { logger } = createMemoryLogger();
    const sender = createAlertSender({ transport: createTelegramBot({ telegram: TELEGRAM, logger }), logger });

    sender.sendAlert({ key: "a", text: "Disk free space is 19.9% (limit 20%)", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(apiCallList.map((call) => call.method)).toEqual(["sendMessage", "sendMessage", "sendMessage"]);
    expect(apiCallList.map((call) => call.payload.chat_id)).toEqual(["111", "222", "333"]);

    for (const call of apiCallList) {
      expect(call.payload.text).toBe(`${HEADER}Disk free space is 19.9% (limit 20%)`);
      expect(Object.keys(call.payload)).not.toContain("parse_mode");
    }
  });

  it("sends text with markup characters as is", async () => {
    const apiCallList: TelegramApiCall[] = [];

    installTelegramApiSpy({ apiCallList, failingChatIdList: [] });

    const { logger } = createMemoryLogger();
    const sender = createAlertSender({
      transport: createTelegramBot({ telegram: { ...TELEGRAM, chatIdList: ["111"] }, logger }),
      logger,
    });
    const text = "Address 10.0.0.2 paused: rateLimited. _a_ *b* [c] (d) e! f.";

    sender.sendAlert({ key: "a", text, minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(apiCallList).toHaveLength(1);
    expect(apiCallList[0]?.payload.text).toBe(`${HEADER}${text}`);
    expect(Object.keys(apiCallList[0]?.payload ?? {})).not.toContain("parse_mode");
  });

  it("keeps sending to the other recipients when one recipient fails, and logs the failure without the bot key", async () => {
    const apiCallList: TelegramApiCall[] = [];

    installTelegramApiSpy({ apiCallList, failingChatIdList: ["222"] });

    const { logger, recordList } = createMemoryLogger();
    const sender = createAlertSender({ transport: createTelegramBot({ telegram: TELEGRAM, logger }), logger });

    sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(apiCallList.map((call) => call.payload.chat_id)).toEqual(["111", "222", "333"]);

    const errorList = recordList.filter((record) => record.level === ERROR_LEVEL);

    expect(errorList).toHaveLength(1);
    expect(JSON.stringify(recordList)).not.toContain("ABC-def_1");
    expect(JSON.stringify(recordList)).not.toContain("123456:");
    expect(JSON.stringify(errorList[0])).toContain("chat 222");
    expect(JSON.stringify(errorList[0])).toContain("bot***");
  });

  it("does not start polling when the sender is created and used", async () => {
    const apiCallList: TelegramApiCall[] = [];
    const launchSpy = vi.spyOn(Telegraf.prototype, "launch");
    const startPollingSpy = vi.spyOn(Telegraf.prototype, "startPolling");

    installTelegramApiSpy({ apiCallList, failingChatIdList: [] });

    const { logger } = createMemoryLogger();
    const sender = createAlertSender({ transport: createTelegramBot({ telegram: TELEGRAM, logger }), logger });

    sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(launchSpy).not.toHaveBeenCalled();
    expect(startPollingSpy).not.toHaveBeenCalled();
    expect(apiCallList.some((call) => call.method === "getUpdates" || call.method === "getMe")).toBe(false);
  });
});
