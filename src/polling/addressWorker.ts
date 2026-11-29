import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { ExchangeResponse, OpenInterestReading } from "../shared/oiParser.types.js";
import { MINUTE_MS } from "../shared/time.js";
import type { AddressWorker, CreateAddressWorkerArgs } from "./addressWorker.types.js";
import { INVALID_SYMBOL_ERROR_CODE } from "./exchangeErrorCode.js";

const MAX_CATCH_UP_SEND_COUNT = 3;
const MAX_LAG_INTERVAL_COUNT = MAX_CATCH_UP_SEND_COUNT - 1;
const STOP_WAIT_MS = 5000;

function createAddressWorker(args: CreateAddressWorkerArgs): AddressWorker {
  const { channel, queue, weightBudgetPerAddress, onSample, logger } = args;
  const sendIntervalMs = MINUTE_MS / weightBudgetPerAddress;
  const inFlightPromiseSet = new Set<Promise<void>>();
  let isRunning = false;
  let nextSendAt = 0;
  let stepTimer: NodeJS.Timeout | null = null;

  function handleRejected(symbol: string, response: ExchangeResponse<OpenInterestReading>): void {
    if (response.errorCode === INVALID_SYMBOL_ERROR_CODE) {
      queue.excludeUntilRefresh(symbol);
      logger.warn(
        { symbol, httpStatus: response.httpStatus, errorCode: response.errorCode },
        "Open interest request rejected, symbol excluded until the next symbol list refresh",
      );

      return;
    }

    queue.requestRetry(symbol);
    logger.warn(
      { symbol, httpStatus: response.httpStatus, errorCode: response.errorCode },
      "Open interest request rejected with an unexpected code, symbol queued for a retry",
    );
  }

  function handleResponse(symbol: string, response: ExchangeResponse<OpenInterestReading>): void {
    if (response.outcome === ExchangeOutcomeEnum.Ok && response.value !== null) {
      try {
        onSample({
          symbol,
          openInterest: response.value.openInterest,
          exchangeTime: response.value.exchangeTime,
          receivedAt: response.receivedAt,
          sourceAddress: channel.sourceAddress,
        });
      } catch (error) {
        logger.error({ err: error, symbol }, "Open interest sample handler failed");
      }

      return;
    }

    if (response.outcome === ExchangeOutcomeEnum.Rejected) {
      handleRejected(symbol, response);

      return;
    }

    if (response.outcome === ExchangeOutcomeEnum.Failed) {
      queue.requestRetry(symbol);
    }
  }

  async function sendOpenInterestRequest(symbol: string): Promise<void> {
    const response = await channel.send((client) => client.fetchOpenInterest(symbol));

    if (response === null) {
      queue.requestRetry(symbol);

      return;
    }

    handleResponse(symbol, response);
  }

  function trackSend(symbol: string): void {
    const trackedPromise: Promise<void> = sendOpenInterestRequest(symbol)
      .catch((error: unknown) => {
        logger.error({ err: error, symbol }, "Open interest request handling failed");
      })
      .finally(() => {
        inFlightPromiseSet.delete(trackedPromise);
      });

    inFlightPromiseSet.add(trackedPromise);
  }

  function attemptSend(): void {
    if (!channel.isSendAllowed()) {
      return;
    }

    const symbol = queue.takeNext();

    if (symbol === null) {
      return;
    }

    trackSend(symbol);
  }

  function scheduleStep(delayMs: number): void {
    stepTimer = setTimeout(runStep, Math.max(0, Math.ceil(delayMs)));
  }

  function runStep(): void {
    stepTimer = null;

    if (!isRunning) {
      return;
    }

    const now = Date.now();

    if (nextSendAt - now > sendIntervalMs) {
      nextSendAt = now;
    }

    nextSendAt = Math.max(nextSendAt, now - MAX_LAG_INTERVAL_COUNT * sendIntervalMs);

    if (now < nextSendAt) {
      scheduleStep(nextSendAt - now);

      return;
    }

    attemptSend();
    nextSendAt += sendIntervalMs;
    scheduleStep(nextSendAt - Date.now());
  }

  function start(): void {
    if (isRunning) {
      return;
    }

    isRunning = true;
    nextSendAt = Date.now();
    runStep();
  }

  async function waitForInFlight(): Promise<void> {
    let waitTimer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<void>((resolve) => {
      waitTimer = setTimeout(resolve, STOP_WAIT_MS);
    });

    await Promise.race([Promise.allSettled([...inFlightPromiseSet]), timeoutPromise]);

    clearTimeout(waitTimer);
  }

  async function stop(): Promise<void> {
    isRunning = false;

    if (stepTimer !== null) {
      clearTimeout(stepTimer);
      stepTimer = null;
    }

    if (inFlightPromiseSet.size === 0) {
      return;
    }

    await waitForInFlight();
  }

  return { start, stop };
}

export { createAddressWorker };
