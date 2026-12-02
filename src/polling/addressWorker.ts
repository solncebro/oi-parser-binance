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
const CLOCK_BACKWARD_TOLERANCE_MS = 1000;

enum SchedulePreparationEnum {
  Ready = "ready",
  NoSymbols = "noSymbols",
  Unavailable = "unavailable",
}

enum SweepRequestResultEnum {
  Answered = "answered",
  NotSent = "notSent",
  Retryable = "retryable",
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
  let pauseTimer: NodeJS.Timeout | null = null;
  let pendingSymbolList: string[] = [];
  let pendingSymbolSet = new Set<string>();
  const sweepInFlightSymbolSet = new Set<string>();
  const retriedSymbolSet = new Set<string>();
  let openSweepStartList: number[] = [];
  let sweepOffsetList: number[] = [];
  let scheduledSymbolCount = 0;
  let lastTargetAt = 0;
  let nextTargetAt: number | null = null;
  let budgetMinuteStart = 0;
  let budgetSentCount = 0;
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
        "Open interest request rejected with an unexpected code, a sweep retries it once",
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

  function registerBudgetSend(): number {
    const minuteStart = getMinuteStart(Date.now());

    if (minuteStart !== budgetMinuteStart) {
      budgetMinuteStart = minuteStart;
      budgetSentCount = 0;
    }

    budgetSentCount += 1;

    return minuteStart;
  }

  function revokeBudgetSend(minuteStart: number): void {
    if (minuteStart === budgetMinuteStart && budgetSentCount > 0) {
      budgetSentCount -= 1;
    }
  }

  function isBudgetExhausted(): boolean {
    const minuteStart = getMinuteStart(Date.now());

    if (minuteStart !== budgetMinuteStart) {
      budgetMinuteStart = minuteStart;
      budgetSentCount = 0;
    }

    return budgetSentCount >= weightBudgetPerAddress;
  }

  async function sendOpenInterestRequest(symbol: string): Promise<void> {
    const minuteStart = registerBudgetSend();
    const response = await channel.send((client) => client.fetchOpenInterest(symbol));

    if (response === null) {
      revokeBudgetSend(minuteStart);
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

  async function performSweepRequest(symbol: string): Promise<SweepRequestResultEnum> {
    const minuteStart = registerBudgetSend();
    const response = await channel.send((client) => client.fetchOpenInterest(symbol));

    if (response === null) {
      revokeBudgetSend(minuteStart);

      return SweepRequestResultEnum.NotSent;
    }

    handleResponse(symbol, response, false);

    const isFailed = response.outcome === ExchangeOutcomeEnum.Failed;
    const isRejectedUnexpectedly =
      response.outcome === ExchangeOutcomeEnum.Rejected && response.errorCode !== INVALID_SYMBOL_ERROR_CODE;

    return isFailed || isRejectedUnexpectedly ? SweepRequestResultEnum.Retryable : SweepRequestResultEnum.Answered;
  }

  function clearPauseTimer(): void {
    if (pauseTimer !== null) {
      clearTimeout(pauseTimer);
      pauseTimer = null;
    }
  }

  function clearSweepQueue(): void {
    pendingSymbolList = [];
    pendingSymbolSet.clear();
    clearPauseTimer();
  }

  function discardSweepQueue(): void {
    clearSweepQueue();
    openSweepStartList = [];
  }

  function abandonSweeps(activeSweep: SweepSettings): void {
    if (pendingSymbolList.length === 0) {
      return;
    }

    const abandonedCount = openSweepStartList.length;

    discardSweepQueue();

    if (!isRunning) {
      return;
    }

    for (let index = 0; index < abandonedCount; index += 1) {
      activeSweep.onSweepResult(SweepResultEnum.SkippedByPause);
    }
  }

  function finishDrainedSweeps(activeSweep: SweepSettings): void {
    if (openSweepStartList.length === 0 || pendingSymbolList.length > 0 || sweepInFlightSymbolSet.size > 0) {
      return;
    }

    const finishedAt = Date.now();
    const finishedStartList = openSweepStartList;

    openSweepStartList = [];

    for (const startedAt of finishedStartList) {
      activeSweep.onSweepResult(SweepResultEnum.Completed);
      activeSweep.onSweepDuration(finishedAt - startedAt);
    }
  }

  function getHoldablePauseEnd(): number | null {
    const pausedUntil = channel.getPausedUntil();

    if (pausedUntil === null || nextTargetAt === null || pausedUntil >= nextTargetAt) {
      return null;
    }

    return pausedUntil;
  }

  function holdOrAbandonQueue(activeSweep: SweepSettings): boolean {
    const pausedUntil = getHoldablePauseEnd();

    if (pausedUntil === null) {
      abandonSweeps(activeSweep);

      return false;
    }

    clearPauseTimer();
    pauseTimer = setTimeout(
      () => {
        pauseTimer = null;
        pumpSweepQueue(activeSweep);
      },
      Math.max(0, pausedUntil - Date.now()) + 1,
    );

    return true;
  }

  function returnToQueueFront(symbol: string): void {
    if (pendingSymbolSet.has(symbol) || !queue.isTakeable(symbol)) {
      return;
    }

    pendingSymbolList.unshift(symbol);
    pendingSymbolSet.add(symbol);
  }

  function scheduleRetryOnce(symbol: string): void {
    const isRetryAllowed =
      !retriedSymbolSet.has(symbol) &&
      queue.isTakeable(symbol) &&
      !pendingSymbolSet.has(symbol) &&
      openSweepStartList.length > 0;

    if (!isRetryAllowed) {
      return;
    }

    retriedSymbolSet.add(symbol);
    pendingSymbolList.push(symbol);
    pendingSymbolSet.add(symbol);
  }

  function pumpSweepQueue(activeSweep: SweepSettings): void {
    if (!isRunning) {
      return;
    }

    const maxLaneCount = Math.max(1, activeSweep.maxInFlightCount - 1);

    while (pendingSymbolList.length > 0 && sweepInFlightSymbolSet.size < maxLaneCount) {
      if (!channel.isSendAllowed()) {
        holdOrAbandonQueue(activeSweep);

        return;
      }

      if (isBudgetExhausted()) {
        break;
      }

      const symbol = pendingSymbolList.shift();

      if (symbol === undefined) {
        break;
      }

      pendingSymbolSet.delete(symbol);

      if (queue.isTakeable(symbol)) {
        trackSweepRequest(symbol, activeSweep);
      }
    }

    finishDrainedSweeps(activeSweep);
  }

  function trackSweepRequest(symbol: string, activeSweep: SweepSettings): void {
    sweepInFlightSymbolSet.add(symbol);

    const trackedPromise: Promise<void> = performSweepRequest(symbol)
      .catch((error: unknown) => {
        logger.error({ err: error, symbol }, "Open interest request handling failed");

        return SweepRequestResultEnum.Answered;
      })
      .then((result) => {
        sweepInFlightSymbolSet.delete(symbol);

        if (result === SweepRequestResultEnum.Retryable) {
          scheduleRetryOnce(symbol);
        }

        if (result === SweepRequestResultEnum.NotSent && holdOrAbandonQueue(activeSweep)) {
          returnToQueueFront(symbol);

          return;
        }

        pumpSweepQueue(activeSweep);
      })
      .catch((error: unknown) => {
        logger.error({ err: error }, "Open interest sweep failed");
      })
      .finally(() => {
        inFlightPromiseSet.delete(trackedPromise);
      });

    inFlightPromiseSet.add(trackedPromise);
  }

  function launchSweep(activeSweep: SweepSettings): void {
    retriedSymbolSet.clear();

    if (!channel.isSendAllowed() && getHoldablePauseEnd() === null) {
      abandonSweeps(activeSweep);
      activeSweep.onSweepResult(SweepResultEnum.SkippedByPause);

      return;
    }

    const takeableSymbolList = queue.getTakeableSymbolList();
    const takeableSymbolSet = new Set(takeableSymbolList);

    pendingSymbolList = pendingSymbolList.filter((symbol) => takeableSymbolSet.has(symbol));
    pendingSymbolSet = new Set(pendingSymbolList);

    if (pendingSymbolList.length > 0) {
      activeSweep.onSweepCarriedOver(pendingSymbolList.length);
    }

    for (const symbol of takeableSymbolList) {
      if (!pendingSymbolSet.has(symbol) && !sweepInFlightSymbolSet.has(symbol)) {
        pendingSymbolList.push(symbol);
        pendingSymbolSet.add(symbol);
      }
    }

    openSweepStartList.push(Date.now());
    pumpSweepQueue(activeSweep);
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
    discardSweepQueue();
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
      nextTargetAt = null;
      scheduleSweepTimer(SCHEDULE_RECHECK_MS, planNextSweep);

      return false;
    }

    leaveFallback(sweep);

    const now = Date.now();

    if (lastTargetAt - now > CLOCK_BACKWARD_TOLERANCE_MS) {
      logger.warn(
        { backwardMs: lastTargetAt - now },
        "Server clock moved backwards, the sweep schedule restarts from the current time",
      );
      lastTargetAt = now;
    }

    const naturalAt = findNextSweepAt(lastTargetAt);
    const targetAt = naturalAt < now - MAX_SWEEP_LATE_MS ? findNextSweepAt(now - MAX_SWEEP_LATE_MS) : naturalAt;

    if (targetAt !== naturalAt) {
      logger.warn({ lateMs: now - naturalAt }, "Sweep start was missed by more than the allowed delay");
    }

    nextTargetAt = targetAt;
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

    clearPauseTimer();

    if (inFlightPromiseSet.size === 0) {
      return;
    }

    await waitForInFlight();
  }

  return { start, stop };
}

export { createAddressWorker };
