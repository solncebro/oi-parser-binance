import type { Mock } from "vitest";

import type { MemoryLogger } from "../health/memoryLogger.testHelper.types.js";
import type { TelegramBot } from "../telegram/telegramBot.types.js";
import type { BotReportEnum } from "./bot.types.js";
import type { FakeTelegram } from "./fakeTelegram.testHelper.types.js";

interface CreateCommandBotHarnessArgs {
  chatIdList?: string[];
}

interface BotLifecycle {
  start(): void;
  stop(): Promise<void>;
}

interface CommandBotHarness {
  bot: BotLifecycle;
  telegramBot: TelegramBot;
  fake: FakeTelegram;
  memoryLogger: MemoryLogger;
  build: Mock<(report: BotReportEnum) => Promise<string>>;
  startAndWaitForPolling(): Promise<void>;
  deliver(update: Record<string, unknown>): Promise<void>;
  dispose(): Promise<void>;
}

interface WaitUntilArgs {
  isReady(): boolean;
  description: string;
}

export type { BotLifecycle, CommandBotHarness, CreateCommandBotHarnessArgs, WaitUntilArgs };
