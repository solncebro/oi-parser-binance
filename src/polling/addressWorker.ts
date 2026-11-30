import { ExchangeOutcomeEnum, SweepResultEnum } from "../shared/oiParser.types.js";
import type { ExchangeResponse, OpenInterestReading } from "../shared/oiParser.types.js";
import { getMinuteStart, MINUTE_MS } from "../shared/time.js";
import type { AddressWorker, CreateAddressWorkerArgs, SweepSettings } from "./addressWorker.types.js";
import { INVALID_SYMBOL_ERROR_CODE } from "./exchangeErrorCode.js";
import { buildSweepSchedule } from "./sweepSchedule.js";

const MAX_CATCH_UP_SEND_COUNT = 3;
const MAX_LAG_INTERVAL_COUNT = MAX_CATCH_UP_SEND_COUNT - 1;
const STOP_WAIT_MS = 5000;
const SCHEDULE_RECHECK_MS = 5000;
const MAX_SWEEP_LATE_MS = 5000;

enum SchedulePreparationEnum {
  Ready = "ready",
  NoSymbols = "noSymbols",
  Unavailable = "unavailable",
}

function createAddressWorker(args: CreateAddressWorkerArgs): AddressWorker {
  const { channel, queue, weightBudgetPerAddress, onSample, logger, sweep } = args;
  const sendIntervalMs = MINUTE_MS / weightBudgetPerAddress;
  const inFlightPromiseSet = new Set<Promise<unknown>>();
  let isRunning = false;
  let isRoundActive = false;
  let nextSendAt = 0;
  let stepTimer: NodeJS.Timeout | null = null;
  let sweepTimer: NodeJS.Timeout | null = null;
  let sweepPromise: Promise<void> | null = null;
  let sweepOffsetList: number[] = [];
  let scheduledSymbolCount = 0;
  let lastTargetAt = 0;
  let isInFallback = false;
  let fallbackDetail = "";

  function handleRejected(
    symbol: string,
    response: ExchangeResponse<OpenInterestReading>,
    isRetryAllowed: boolean,
  ): void {
    if (response.errorCode === INVALID_SYMBOL_ERROR_CODE) {
      queue.excludeUntilRefresh(symbol);
      logger.warn(
        { symbol, httpStatus: response.httpStatus, errorCode: response.errorCode },
        "Open interest request rejected, symbol excluded until the next symbol list refresh",
      );

      return;
    }

    if (!isRetryAllowed) {
      logger.warn(
        { symbol, httpStatus: response.httpStatus, errorCode: response.errorCode },
        "Open interest request rejected with an unexpected code, the next sweep asks again",
      );

      return;
    }

    queue.requestRetry(symbol);
    logger.warn(
      { symbol, httpStatus: response.httpStatus, errorCode: response.errorCode },
      "Open interest request rejected with an unexpected code, symbol queued for a retry",
    );
  }

  function handleResponse(
    symbol: string,
    response: ExchangeResponse<OpenInterestReading>,
    isRetryAllowed: boolean,
  ): void {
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
      handleRejected(symbol, response, isRetryAllowed);

      return;
    }

    if (response.outcome === ExchangeOutcomeEnum.Failed && isRetryAllowed) {
      queue.requestRetry(symbol);
    }
  }

  async function sendOpenInterestRequest(symbol: string): Promise<void> {
    const response = await channel.send((client) => client.fetchOpenInterest(symbol));

    if (response === null) {
      queue.requestRetry(symbol);

      return;
    }

    handleResponse(symbol, response, true);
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

    if (!isRunning || !isRoundActive) {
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

  function startRound(): void {
    isRoundActive = true;
    nextSendAt = Date.now();
    runStep();
  }

  function stopRound(): void {
    isRoundActive = false;

    if (stepTimer !== null) {
      clearTimeout(stepTimer);
      stepTimer = null;
    }
  }

  async function performSweepRequest(symbol: string): Promise<boolean> {
    const response = await channel.send((client) => client.fetchOpenInterest(symbol));

    if (response === null) {
      return false;
    }

    handleResponse(symbol, response, false);

    return true;
  }

  function trackSweepRequest(symbol: string): Promise<boolean> {
    const trackedPromise: Promise<boolean> = performSweepRequest(symbol)
      .catch((error: unknown) => {
        logger.error({ err: error, symbol }, "Open interest request handling failed");

        return true;
      })
      .finally(() => {
        inFlightPromiseSet.delete(trackedPromise);
      });

    inFlightPromiseSet.add(trackedPromise);

    return trackedPromise;
  }

  async function executeSweep(symbolList: string[], maxInFlightCount: number): Promise<boolean> {
    const laneCount = Math.min(Math.max(1, maxInFlightCount - 1), symbolList.length);
    let nextIndex = 0;
    let isInterrupted = false;

    async function runLane(): Promise<void> {
      while (isRunning && !isInterrupted) {
        const symbol = symbolList[nextIndex];

        if (symbol === undefined) {
          return;
        }

        nextIndex += 1;

        if (!(await trackSweepRequest(symbol))) {
          isInterrupted = true;
        }
      }
    }

    await Promise.all(Array.from({ length: laneCount }, () => runLane()));

    return !isInterrupted;
  }

  function launchSweep(activeSweep: SweepSettings): void {
    if (sweepPromise !== null) {
      activeSweep.onSweepResult(SweepResultEnum.SkippedByUnfinished);

      return;
    }

    if (!channel.isSendAllowed()) {
      activeSweep.onSweepResult(SweepResultEnum.SkippedByPause);

      return;
    }

    const trackedPromise: Promise<void> = executeSweep(queue.getTakeableSymbolList(), activeSweep.maxInFlightCount)
      .then((isCompleted) => {
        if (isRunning) {
          activeSweep.onSweepResult(isCompleted ? SweepResultEnum.Completed : SweepResultEnum.SkippedByPause);
        }
      })
      .catch((error: unknown) => {
        logger.error({ err: error }, "Open interest sweep failed");
      })
      .finally(() => {
        sweepPromise = null;
      });

    sweepPromise = trackedPromise;
  }

  function prepareSchedule(activeSweep: SweepSettings): SchedulePreparationEnum {
    const symbolCount = queue.getSize();

    if (symbolCount === 0) {
      return SchedulePreparationEnum.NoSymbols;
    }

    if (symbolCount === scheduledSymbolCount && sweepOffsetList.length > 0) {
      return SchedulePreparationEnum.Ready;
    }

    try {
      const schedule = buildSweepSchedule({
        addressCount: activeSweep.addressCount,
        symbolCount,
        budgetPerAddress: weightBudgetPerAddress,
        denseWindowStartMs: activeSweep.denseWindowStartMs,
        denseWindowEndMs: activeSweep.denseWindowEndMs,
        denseSweepSharePercent: activeSweep.denseSweepSharePercent,
        endGuardMs: activeSweep.endGuardMs,
      });

      sweepOffsetList = schedule.sweepList
        .filter((entry) => entry.addressIndex === activeSweep.addressIndex)
        .map((entry) => entry.offsetMs);
      scheduledSymbolCount = symbolCount;

      return SchedulePreparationEnum.Ready;
    } catch (error) {
      sweepOffsetList = [];
      scheduledSymbolCount = 0;
      fallbackDetail = error instanceof Error ? error.message : String(error);

      return SchedulePreparationEnum.Unavailable;
    }
  }

  function findNextSweepAt(afterAt: number): number {
    const minuteStart = getMinuteStart(afterAt);
    const offsetInMinute = sweepOffsetList.find((offsetMs) => minuteStart + offsetMs > afterAt);

    if (offsetInMinute !== undefined) {
      return minuteStart + offsetInMinute;
    }

    return minuteStart + MINUTE_MS + (sweepOffsetList[0] ?? 0);
  }

  function scheduleSweepTimer(delayMs: number, handler: () => void): void {
    sweepTimer = setTimeout(handler, Math.max(0, Math.ceil(delayMs)));
  }

  function enterFallback(activeSweep: SweepSettings): void {
    if (isInFallback) {
      return;
    }

    isInFallback = true;
    logger.warn({ detail: fallbackDetail }, "Sweep schedule is unavailable, falling back to round polling");
    activeSweep.onScheduleUnavailable(fallbackDetail);
    startRound();
  }

  function leaveFallback(activeSweep: SweepSettings): void {
    if (!isInFallback) {
      return;
    }

    isInFallback = false;
    lastTargetAt = Date.now();
    stopRound();
    logger.info("Sweep schedule is available again, sweep polling resumed");
    activeSweep.onScheduleRestored();
  }

  function planNextSweep(): boolean {
    sweepTimer = null;

    if (!isRunning || sweep === undefined) {
      return false;
    }

    const preparation = prepareSchedule(sweep);

    if (preparation !== SchedulePreparationEnum.Ready) {
      if (preparation === SchedulePreparationEnum.Unavailable) {
        enterFallback(sweep);
      }

      lastTargetAt = Date.now();
      scheduleSweepTimer(SCHEDULE_RECHECK_MS, planNextSweep);

      return false;
    }

    leaveFallback(sweep);

    const now = Date.now();
    const naturalAt = findNextSweepAt(lastTargetAt);
    const targetAt = naturalAt < now - MAX_SWEEP_LATE_MS ? findNextSweepAt(now - MAX_SWEEP_LATE_MS) : naturalAt;

    if (targetAt !== naturalAt) {
      logger.warn({ lateMs: now - naturalAt }, "Sweep start was missed by more than the allowed delay");
    }

    scheduleSweepTimer(targetAt - now, () => {
      lastTargetAt = targetAt;

      if (planNextSweep() && isRunning) {
        launchSweep(sweep);
      }
    });

    return true;
  }

  function start(): void {
    if (isRunning) {
      return;
    }

    isRunning = true;

    if (sweep === undefined) {
      startRound();

      return;
    }

    lastTargetAt = Date.now();
    planNextSweep();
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
    stopRound();

    if (sweepTimer !== null) {
      clearTimeout(sweepTimer);
      sweepTimer = null;
    }

    if (inFlightPromiseSet.size === 0) {
      return;
    }

    await waitForInFlight();
  }

  return { start, stop };
}

export { createAddressWorker };
