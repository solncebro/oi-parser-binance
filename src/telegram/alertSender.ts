import { createBotRegistry } from "@solncebro/telegram-engine";

import type { Alert } from "../shared/oiParser.types.js";
import type {
  AlertKeyState,
  AlertTransport,
  BuildMessageTextArgs,
  CreateAlertSenderArgs,
  CreateTelegramTransportArgs,
  DeliverArgs,
  DrainableAlertSender,
  PendingRetry,
} from "./alertSender.types.js";

const MESSAGE_PREFIX = "[oi-parser-binance] ";
const BOT_NAME = "oi-parser-alerts";
const SEND_TIMEOUT_MS = 15_000;
const RETRY_INTERVAL_MS = 60_000;
const FAST_RETRY_COUNT = 30;
const SLOW_RETRY_INTERVAL_MS = 600_000;
const LATE_DELIVERY_MS = 60_000;
const REPEAT_GROWTH_FACTOR = 4;
const MAX_REPEAT_INTERVAL_MS = 3_600_000;
const SERIES_RESET_MIN_MS = 120_000;
const BOT_TOKEN_PATTERN = /bot\d+:[A-Za-z0-9_-]+/g;

function maskBotToken(text: string): string {
  return text.replace(BOT_TOKEN_PATTERN, "bot***");
}

function describeError(error: unknown): string {
  return maskBotToken(error instanceof Error ? error.message : String(error));
}

function computeRepeatIntervalMs(baseIntervalMs: number, sentCount: number): number {
  if (baseIntervalMs >= MAX_REPEAT_INTERVAL_MS) {
    return baseIntervalMs;
  }

  return Math.min(baseIntervalMs * REPEAT_GROWTH_FACTOR ** Math.max(sentCount - 1, 0), MAX_REPEAT_INTERVAL_MS);
}

function buildMessageText(args: BuildMessageTextArgs): string {
  const { text, firstArrivalAt, sentAt } = args;
  const lateSuffix =
    sentAt - firstArrivalAt > LATE_DELIVERY_MS ? ` (raised at ${new Date(firstArrivalAt).toISOString()})` : "";

  return `${MESSAGE_PREFIX}${text}${lateSuffix}`;
}

function isRetryDue(pendingRetry: PendingRetry, now: number): boolean {
  return pendingRetry.attemptCount < FAST_RETRY_COUNT || now - pendingRetry.lastAttemptAt >= SLOW_RETRY_INTERVAL_MS;
}

function createTelegramTransport(args: CreateTelegramTransportArgs): AlertTransport {
  const { telegram, logger } = args;
  const registry = createBotRegistry({
    allowedPeerList: telegram.chatIdList,
    onLog: (message, payload) => {
      logger.debug(
        { detail: maskBotToken(JSON.stringify(payload ?? {})) },
        `Telegram transport: ${maskBotToken(message)}`,
      );
    },
  });

  registry.register({ botToken: telegram.botToken, botName: BOT_NAME });

  const sender = registry.createSender(BOT_NAME);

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

  return { sendText };
}

function createAlertSender(args: CreateAlertSenderArgs): DrainableAlertSender {
  const { telegram, logger } = args;
  const transport = args.transport ?? (telegram === null ? null : createTelegramTransport({ telegram, logger }));
  const keyStateByKey = new Map<string, AlertKeyState>();
  const pendingRetryByKey = new Map<string, PendingRetry>();
  let retryTimer: NodeJS.Timeout | null = null;
  let sendChain: Promise<void> = Promise.resolve();

  if (transport === null) {
    logger.warn("Telegram alerts are disabled: TELEGRAM_BOT_TOKEN is not set");
  }

  async function sendWithTimeout(activeTransport: AlertTransport, text: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Alert send timed out"));
      }, SEND_TIMEOUT_MS);
    });

    try {
      await Promise.race([activeTransport.sendText(text), timeoutPromise]);
    } finally {
      clearTimeout(timer);
    }
  }

  function getKeyState(key: string): AlertKeyState {
    const existingState = keyStateByKey.get(key);

    if (existingState !== undefined) {
      return existingState;
    }

    const freshState: AlertKeyState = { lastSuccessAt: null, successCount: 0, lastArrivalAt: null, inFlightCount: 0 };

    keyStateByKey.set(key, freshState);

    return freshState;
  }

  function recordSuccess(state: AlertKeyState): void {
    state.lastSuccessAt = Date.now();
    state.successCount += 1;
  }

  function touchKeyState(alert: Alert, now: number): AlertKeyState {
    const state = getKeyState(alert.key);
    const resetGapMs = Math.max(2 * alert.minRepeatIntervalMs, SERIES_RESET_MIN_MS);

    if (state.lastArrivalAt !== null && now - state.lastArrivalAt > resetGapMs) {
      state.successCount = 0;
      state.lastSuccessAt = null;
    }

    state.lastArrivalAt = now;

    return state;
  }

  function isRepeat(state: AlertKeyState, alert: Alert, now: number): boolean {
    if (state.inFlightCount > 0) {
      return true;
    }

    if (state.lastSuccessAt === null) {
      return false;
    }

    return now - state.lastSuccessAt < computeRepeatIntervalMs(alert.minRepeatIntervalMs, state.successCount);
  }

  function scheduleRetry(activeTransport: AlertTransport): void {
    if (retryTimer !== null || pendingRetryByKey.size === 0) {
      return;
    }

    retryTimer = setTimeout(() => {
      runRetryPass(activeTransport);
    }, RETRY_INTERVAL_MS);
    retryTimer.unref();
  }

  async function attemptRetry(activeTransport: AlertTransport, key: string): Promise<void> {
    const pendingRetry = pendingRetryByKey.get(key);

    if (pendingRetry === undefined) {
      return;
    }

    const sentText = pendingRetry.text;

    try {
      await sendWithTimeout(
        activeTransport,
        buildMessageText({ text: sentText, firstArrivalAt: pendingRetry.firstArrivalAt, sentAt: Date.now() }),
      );
    } catch (error) {
      pendingRetry.attemptCount += 1;
      pendingRetry.lastAttemptAt = Date.now();
      logger.error(
        { alertKey: key, attemptCount: pendingRetry.attemptCount, errorText: describeError(error) },
        "Alert delivery failed",
      );

      return;
    }

    const state = getKeyState(key);

    recordSuccess(state);

    if (pendingRetry.text === sentText) {
      pendingRetryByKey.delete(key);
    } else {
      pendingRetry.firstArrivalAt = state.lastArrivalAt ?? Date.now();
      pendingRetry.attemptCount = 1;
      pendingRetry.lastAttemptAt = Date.now();
    }

    logger.info({ alertKey: key, attemptCount: pendingRetry.attemptCount }, "alert delivered after retry");
  }

  function runRetryPass(activeTransport: AlertTransport): void {
    retryTimer = null;
    sendChain = sendChain.then(async () => {
      const now = Date.now();
      const dueKeyList = [...pendingRetryByKey.entries()]
        .filter(([, pendingRetry]) => isRetryDue(pendingRetry, now))
        .map(([key]) => key);

      for (const key of dueKeyList) {
        await attemptRetry(activeTransport, key);
      }

      scheduleRetry(activeTransport);
    });
  }

  function registerDeliveryFailure(args: DeliverArgs, error: unknown): void {
    const { alert, firstArrivalAt } = args;
    const pendingRetry = pendingRetryByKey.get(alert.key);

    if (pendingRetry === undefined) {
      pendingRetryByKey.set(alert.key, {
        text: alert.text,
        firstArrivalAt,
        attemptCount: 1,
        lastAttemptAt: Date.now(),
      });
    } else {
      pendingRetry.text = alert.text;
    }

    logger.error({ alertKey: alert.key, attemptCount: 1, errorText: describeError(error) }, "Alert delivery failed");
  }

  async function deliver(activeTransport: AlertTransport, args: DeliverArgs): Promise<void> {
    const { alert, firstArrivalAt } = args;
    const state = getKeyState(alert.key);

    try {
      await sendWithTimeout(
        activeTransport,
        buildMessageText({ text: alert.text, firstArrivalAt, sentAt: Date.now() }),
      );
      recordSuccess(state);
    } catch (error) {
      registerDeliveryFailure(args, error);
      scheduleRetry(activeTransport);
    } finally {
      state.inFlightCount -= 1;
    }
  }

  function sendAlert(alert: Alert): void {
    try {
      const now = Date.now();
      const state = touchKeyState(alert, now);
      const pendingRetry = pendingRetryByKey.get(alert.key);

      if (pendingRetry !== undefined) {
        pendingRetry.text = alert.text;
        logger.debug({ alertKey: alert.key, alertText: alert.text }, "alert text replaced while waiting for retry");

        return;
      }

      if (alert.minRepeatIntervalMs !== 0 && isRepeat(state, alert, now)) {
        logger.debug({ alertKey: alert.key, alertText: alert.text }, "alert suppressed as a repeat");

        return;
      }

      logger.warn({ alertKey: alert.key, alertText: alert.text }, "alert");

      if (transport === null) {
        recordSuccess(state);

        return;
      }

      state.inFlightCount += 1;
      sendChain = sendChain.then(() => deliver(transport, { alert, firstArrivalAt: now }));
    } catch {
      return;
    }
  }

  async function drain(): Promise<void> {
    await sendChain;
  }

  return { sendAlert, drain };
}

export { createAlertSender };
