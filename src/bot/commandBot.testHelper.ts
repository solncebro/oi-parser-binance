import { vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { createTelegramBot } from "../telegram/telegramBot.js";
import type { BotReportEnum } from "./bot.types.js";
import { createCommandBot } from "./commandBot.js";
import type {
  BotLifecycle,
  CommandBotHarness,
  CreateCommandBotHarnessArgs,
  WaitUntilArgs,
} from "./commandBot.testHelper.types.js";
import { installFakeTelegram } from "./fakeTelegram.testHelper.js";

const TELEGRAM_TOKEN = "123456:ABC-def_1";
const OWN_CHAT_ID = "111";
const GROUP_CHAT_ID = "-100222";
const FOREIGN_CHAT_ID = "999";
const WAIT_TIMEOUT_MS = 5000;
const WAIT_STEP_MS = 5;
const START_RETRY_DELAY_MS = 100;

async function waitUntil(args: WaitUntilArgs): Promise<void> {
  const deadlineMs = performance.now() + WAIT_TIMEOUT_MS;

  while (!args.isReady()) {
    if (performance.now() > deadlineMs) {
      throw new Error(`Timed out waiting for: ${args.description}`);
    }

    await new Promise<void>((resolve) => setTimeout(resolve, WAIT_STEP_MS));
  }
}

function createCommandBotHarness(args: CreateCommandBotHarnessArgs = {}): CommandBotHarness {
  const fake = installFakeTelegram();
  const memoryLogger = createMemoryLogger();
  const build = vi.fn((report: BotReportEnum): Promise<string> => Promise.resolve(`reply:${report}`));
  const chatIdList = args.chatIdList ?? [OWN_CHAT_ID, GROUP_CHAT_ID];
  const telegramBot = createTelegramBot({
    telegram: { botToken: TELEGRAM_TOKEN, chatIdList },
    logger: memoryLogger.logger,
    startRetryDelayMs: START_RETRY_DELAY_MS,
  });
  const commandBot = createCommandBot({ chatIdList, reports: { build }, logger: memoryLogger.logger });
  const bot: BotLifecycle = {
    start: () => {
      telegramBot.start(commandBot);
    },
    stop: () => telegramBot.stop(),
  };

  async function startAndWaitForPolling(): Promise<void> {
    bot.start();
    await waitUntil({ isReady: () => fake.countCalls("getUpdates") >= 1, description: "polling has started" });
  }

  async function deliver(update: Record<string, unknown>): Promise<void> {
    const pollCountBefore = fake.countCalls("getUpdates");

    fake.enqueueUpdate(update);
    await waitUntil({
      isReady: () => fake.countCalls("getUpdates") > pollCountBefore,
      description: "the update is handled",
    });
  }

  async function dispose(): Promise<void> {
    await bot.stop();
    fake.restore();
    vi.useRealTimers();
  }

  return { bot, telegramBot, fake, memoryLogger, build, startAndWaitForPolling, deliver, dispose };
}

export { createCommandBotHarness, FOREIGN_CHAT_ID, GROUP_CHAT_ID, OWN_CHAT_ID, TELEGRAM_TOKEN, waitUntil };
