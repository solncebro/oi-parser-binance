import { setTimeout as delay } from "node:timers/promises";

import { createBotRegistry, registerBotCommands } from "@solncebro/telegram-engine";

import type { CommandBot } from "../bot/commandBot.types.js";
import { createResilientStarter } from "./resilientStarter.js";
import type { ResilientStarter } from "./resilientStarter.types.js";
import type { CreateTelegramBotArgs, TelegramBot } from "./telegramBot.types.js";
import { describeError, maskBotToken } from "./telegramErrorText.js";

const BOT_NAME = "oi-parser-binance";
const BOT_START_RETRY_MS = 60_000;
const STOP_WAIT_MS = 3000;
const STOP_RETRY_MS = 50;
const LAUNCH_ABORTED_TEXT = "Telegram bot was stopped before polling began";
const ALLOWED_UPDATE_LIST = ["message", "callback_query"] as const;

async function waitWithLimit(waitedPromise: Promise<void>, limitMs: number): Promise<void> {
  const timeoutController = new AbortController();
  const timeoutPromise = delay(limitMs, undefined, { signal: timeoutController.signal }).catch(() => undefined);

  await Promise.race([waitedPromise, timeoutPromise]);
  timeoutController.abort();
}

function createTelegramBot(args: CreateTelegramBotArgs): TelegramBot {
  const { telegram, logger } = args;
  const startRetryDelayMs = args.startRetryDelayMs ?? BOT_START_RETRY_MS;
  const registry = createBotRegistry({
    allowedPeerList: telegram.chatIdList,
    onLog: (message, payload) => {
      logger.debug({ detail: maskBotToken(JSON.stringify(payload ?? {})) }, `Telegram bot: ${maskBotToken(message)}`);
    },
  });
  let requestBotRestart: (() => void) | null = null;

  function handleBotFailure(error: unknown): void {
    logger.error(
      { errorText: describeError(error) },
      "Telegram bot polling failed, a background relaunch will be scheduled",
    );
    requestBotRestart?.();
  }

  const instance = registry.register({ botToken: telegram.botToken, botName: BOT_NAME, onError: handleBotFailure });
  const sender = registry.createSender(BOT_NAME);
  let starter: ResilientStarter | null = null;
  let launchPromise: Promise<void> = Promise.resolve();
  let isLaunchActive = false;
  let isCommandsRegistered = false;
  let isStartRequested = false;
  let isBotStopped = false;

  async function sendText(text: string): Promise<void> {
    if (sender === undefined) {
      throw new Error("Telegram sender is unavailable");
    }

    const failureTextList: string[] = [];

    for (const chatId of telegram.chatIdList) {
      try {
        await sender.sendMessage({ message: text, peer: chatId });
      } catch (error) {
        failureTextList.push(`chat ${chatId}: ${describeError(error)}`);
      }
    }

    if (failureTextList.length > 0) {
      throw new Error(
        `Failed to send to ${String(failureTextList.length)} of ${String(telegram.chatIdList.length)} chats: ${failureTextList.join("; ")}`,
      );
    }
  }

  function isStopRequested(): boolean {
    return isBotStopped;
  }

  function handleLaunchReached(): void {
    if (isStopRequested()) {
      throw new Error(LAUNCH_ABORTED_TEXT);
    }
  }

  function handleLaunchFailure(error: unknown): void {
    if (isStopRequested()) {
      logger.debug({ errorText: describeError(error) }, "Telegram bot stopped with an error after the stop request");

      return;
    }

    handleBotFailure(error);
  }

  function launchPolling(): void {
    isLaunchActive = true;
    launchPromise = instance.bot
      .launch({ dropPendingUpdates: true, allowedUpdates: [...ALLOWED_UPDATE_LIST] }, handleLaunchReached)
      .then(() => {
        isLaunchActive = false;
      })
      .catch((error: unknown) => {
        isLaunchActive = false;
        handleLaunchFailure(error);
      });
    logger.info({ allowedChatCount: telegram.chatIdList.length }, "Telegram bot is starting");
  }

  async function attemptNetworkStart(commandBot: CommandBot): Promise<void> {
    if (isStopRequested()) {
      return;
    }

    if (!isCommandsRegistered) {
      await registerBotCommands({
        bot: instance.bot,
        commandConfigList: commandBot.commandConfigList,
        callbackQueryHandler: commandBot.callbackQueryHandler,
        onError: (message, payload) => {
          logger.error({ errorText: describeError(payload?.error) }, message);
        },
      });
      isCommandsRegistered = true;
    }

    if (isStopRequested()) {
      return;
    }

    launchPolling();
  }

  function start(commandBot: CommandBot): void {
    if (isBotStopped || isStartRequested) {
      return;
    }

    isStartRequested = true;
    instance.bot.start(commandBot.startHandler);

    const activeStarter = createResilientStarter({
      attempt: () => attemptNetworkStart(commandBot),
      retryDelayMs: startRetryDelayMs,
      label: "Telegram bot",
      logger,
    });

    starter = activeStarter;
    requestBotRestart = () => {
      activeStarter.requestRetry();
    };
    activeStarter.start().catch(() => undefined);
  }

  async function tryStopPolling(): Promise<boolean> {
    try {
      await registry.stopAll("shutdown");

      return true;
    } catch {
      return false;
    }
  }

  async function stopLaunch(signal: AbortSignal): Promise<void> {
    while (isLaunchActive && !signal.aborted) {
      if (await tryStopPolling()) {
        await launchPromise;

        return;
      }

      await delay(STOP_RETRY_MS, undefined, { signal }).catch(() => undefined);
    }
  }

  async function stop(): Promise<void> {
    isBotStopped = true;
    starter?.stop();

    const waitController = new AbortController();

    await waitWithLimit(stopLaunch(waitController.signal), STOP_WAIT_MS);
    waitController.abort();
  }

  return { sendText, start, stop };
}

export { createTelegramBot };
