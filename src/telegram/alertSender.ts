import { AlertDecisionEnum } from "../shared/oiParser.types.js";
import type { Alert } from "../shared/oiParser.types.js";
import type {
  AlertKeyState,
  AlertTransport,
  BuildMessageTextArgs,
  CreateAlertSenderArgs,
  DeliverArgs,
  DrainableAlertSender,
  PendingRetry,
} from "./alertSender.types.js";
import { describeError } from "./telegramErrorText.js";

const MESSAGE_PREFIX = "[oi-parser-binance] ";
const SEND_TIMEOUT_MS = 15_000;
const RETRY_INTERVAL_MS = 60_000;
const FAST_RETRY_COUNT = 30;
const SLOW_RETRY_INTERVAL_MS = 600_000;
const LATE_DELIVERY_MS = 60_000;
const REPEAT_GROWTH_FACTOR = 4;
const MAX_REPEAT_INTERVAL_MS = 3_600_000;
const SERIES_RESET_MIN_MS = 120_000;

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

function createAlertSender(args: CreateAlertSenderArgs): DrainableAlertSender {
  const { transport, logger } = args;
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

    const freshState: AlertKeyState = {
      lastSuccessAt: null,
      successCount: 0,
      lastArrivalAt: null,
      inFlightCount: 0,
      generation: 0,
    };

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

    if (pendingRetryByKey.get(key) !== pendingRetry) {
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
    const { alert, firstArrivalAt, generation } = args;
    const state = getKeyState(alert.key);

    if (state.generation !== generation) {
      logger.debug({ alertKey: alert.key }, "alert dropped: its key was reset before delivery");

      return;
    }

    try {
      await sendWithTimeout(
        activeTransport,
        buildMessageText({ text: alert.text, firstArrivalAt, sentAt: Date.now() }),
      );

      if (state.generation === generation) {
        recordSuccess(state);
      }
    } catch (error) {
      if (state.generation === generation) {
        registerDeliveryFailure(args, error);
        scheduleRetry(activeTransport);
      }
    } finally {
      if (state.generation === generation) {
        state.inFlightCount -= 1;
      }
    }
  }

  function sendAlert(alert: Alert): AlertDecisionEnum {
    try {
      const now = Date.now();
      const state = touchKeyState(alert, now);
      const pendingRetry = pendingRetryByKey.get(alert.key);

      if (pendingRetry !== undefined) {
        pendingRetry.text = alert.text;
        logger.debug({ alertKey: alert.key, alertText: alert.text }, "alert text replaced while waiting for retry");

        return AlertDecisionEnum.Suppressed;
      }

      if (alert.minRepeatIntervalMs !== 0 && isRepeat(state, alert, now)) {
        logger.debug({ alertKey: alert.key, alertText: alert.text }, "alert suppressed as a repeat");

        return AlertDecisionEnum.Suppressed;
      }

      const alertLogLevel = alert.isRoutine === true ? "info" : "warn";

      logger[alertLogLevel]({ alertKey: alert.key, alertText: alert.text }, "alert");

      if (transport === null) {
        recordSuccess(state);

        return AlertDecisionEnum.Sent;
      }

      const { generation } = state;

      state.inFlightCount += 1;
      sendChain = sendChain.then(() => deliver(transport, { alert, firstArrivalAt: now, generation }));

      return AlertDecisionEnum.Sent;
    } catch {
      return AlertDecisionEnum.Suppressed;
    }
  }

  function resetKey(key: string): void {
    const state = keyStateByKey.get(key);

    if (state !== undefined) {
      state.generation += 1;
      state.lastSuccessAt = null;
      state.successCount = 0;
      state.lastArrivalAt = null;
      state.inFlightCount = 0;
    }

    pendingRetryByKey.delete(key);
  }

  async function drain(): Promise<void> {
    await sendChain;
  }

  return { sendAlert, resetKey, drain };
}

export { createAlertSender };
