import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCommandBot } from "../bot/commandBot.js";
import { createUnauthorizedError, installFakeTelegram } from "../bot/fakeTelegram.testHelper.js";
import type { FakeTelegram } from "../bot/fakeTelegram.testHelper.types.js";
import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import type { MemoryLogger } from "../health/memoryLogger.testHelper.types.js";
import { createTelegramBot } from "./telegramBot.js";
import type { TelegramBot } from "./telegramBot.types.js";

const TOKEN = "123456:ABC-def_1";
const TOKEN_SECRET_PART = "ABC-def_1";
const CHAT_ID_LIST = ["111"];
const RETRY_INTERVAL_MS = 60_000;
const ERROR_LEVEL = 50;
const FAILURE_MESSAGE = "Telegram bot polling failed, a background relaunch will be scheduled";

describe("telegram bot with a permanent access refusal", () => {
  let fake: FakeTelegram;
  let memoryLogger: MemoryLogger;
  let bot: TelegramBot;

  function startBot(): void {
    bot.start(
      createCommandBot({
        chatIdList: CHAT_ID_LIST,
        reports: { build: () => Promise.resolve("reply") },
        logger: memoryLogger.logger,
      }),
    );
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fake = installFakeTelegram();
    memoryLogger = createMemoryLogger();
    bot = createTelegramBot({
      telegram: { botToken: TOKEN, chatIdList: CHAT_ID_LIST },
      logger: memoryLogger.logger,
    });
    fake.failEvery("getMe", createUnauthorizedError());
    fake.failEvery("getUpdates", createUnauthorizedError());
  });

  afterEach(async () => {
    await bot.stop();
    fake.restore();
    vi.useRealTimers();
  });

  it("keeps retrying the start every 60 s without crashing and logs each failure without the bot key", async () => {
    startBot();
    await vi.advanceTimersByTimeAsync(0);

    const attemptCountList = [fake.countCalls("getMe")];

    for (let intervalIndex = 0; intervalIndex < 3; intervalIndex += 1) {
      await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS);
      attemptCountList.push(fake.countCalls("getMe"));
    }

    expect(attemptCountList[0]).toBeGreaterThanOrEqual(1);
    expect(attemptCountList[1]).toBeGreaterThan(attemptCountList[0] ?? 0);
    expect(attemptCountList[2]).toBeGreaterThan(attemptCountList[1] ?? 0);
    expect(attemptCountList[3]).toBeGreaterThan(attemptCountList[2] ?? 0);
    expect(attemptCountList[3]).toBeGreaterThanOrEqual(3);

    const errorList = memoryLogger.recordList.filter((record) => record.level >= ERROR_LEVEL);

    expect(errorList.length).toBeGreaterThanOrEqual(3);
    expect(errorList.every((record) => record.msg === FAILURE_MESSAGE)).toBe(true);
    expect(errorList.every((record) => record.errorText === "401: Unauthorized")).toBe(true);
    expect(JSON.stringify(memoryLogger.recordList)).not.toContain(TOKEN_SECRET_PART);
  });

  it("stops after the refusals and makes no new attempts afterwards", async () => {
    startBot();
    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS);
    await bot.stop();

    const attemptCountAfterStop = fake.countCalls("getMe");

    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS);

    expect(fake.countCalls("getMe")).toBe(attemptCountAfterStop);
  });
});
