import { formatUtcTimestamp, getMinuteStart, MINUTE_MS } from "../shared/time.js";
import { toSafeErrorText } from "../shared/safeErrorText.js";
import type { CreateKlineRetentionCleanerArgs, KlineRetentionCleaner } from "./klineRetentionCleaner.types.js";

const RETENTION_DAY_COUNT = 14;
const DAY_MS = 24 * 60 * MINUTE_MS;
const DEFAULT_FIRST_PASS_DELAY_MS = 5 * MINUTE_MS;
const DEFAULT_PASS_INTERVAL_MS = 60 * MINUTE_MS;
const DEFAULT_SYMBOL_PAUSE_MS = 100;

function createKlineRetentionCleaner(args: CreateKlineRetentionCleanerArgs): KlineRetentionCleaner {
  const { store, logger } = args;
  const firstPassDelayMs = args.firstPassDelayMs ?? DEFAULT_FIRST_PASS_DELAY_MS;
  const passIntervalMs = args.passIntervalMs ?? DEFAULT_PASS_INTERVAL_MS;
  const symbolPauseMs = args.symbolPauseMs ?? DEFAULT_SYMBOL_PAUSE_MS;
  let passTimer: NodeJS.Timeout | null = null;
  let pauseTimer: NodeJS.Timeout | null = null;
  let resumePause: (() => void) | null = null;
  let isRunning = false;
  let runNumber = 0;

  function isCurrent(passRunNumber: number): boolean {
    return isRunning && passRunNumber === runNumber;
  }

  function pauseBetweenSymbols(passRunNumber: number): Promise<void> {
    if (!isCurrent(passRunNumber)) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      resumePause = resolve;
      pauseTimer = setTimeout(() => {
        pauseTimer = null;
        resumePause = null;
        resolve();
      }, symbolPauseMs);
      pauseTimer.unref();
    });
  }

  async function runPass(passRunNumber: number): Promise<void> {
    const startedAtMs = Date.now();
    const cutoffTimeMs = getMinuteStart(startedAtMs) - RETENTION_DAY_COUNT * DAY_MS;
    let deletedRowCount = 0;

    try {
      const symbolList = await store.readSymbolList();

      for (const symbol of symbolList) {
        if (!isCurrent(passRunNumber)) {
          return;
        }

        deletedRowCount += await store.deleteRowsBefore({ symbol, beforeTimeMs: cutoffTimeMs });
        await pauseBetweenSymbols(passRunNumber);
      }

      if (!isCurrent(passRunNumber)) {
        return;
      }

      logger.info(
        {
          deletedRowCount,
          symbolCount: symbolList.length,
          cutoffTime: formatUtcTimestamp(cutoffTimeMs),
          durationMs: Date.now() - startedAtMs,
        },
        "Old klines deleted",
      );
    } catch (error) {
      if (!isCurrent(passRunNumber)) {
        return;
      }

      logger.warn(
        { errorText: toSafeErrorText(error), deletedRowCount },
        "Old kline cleanup failed, the next pass will retry",
      );
    }
  }

  async function runPassThenSchedule(passRunNumber: number): Promise<void> {
    try {
      await runPass(passRunNumber);
    } finally {
      if (isCurrent(passRunNumber)) {
        schedulePass(passRunNumber, passIntervalMs);
      }
    }
  }

  function schedulePass(passRunNumber: number, delayMs: number): void {
    passTimer = setTimeout(() => {
      passTimer = null;
      runPassThenSchedule(passRunNumber).catch((error: unknown) => {
        logger.error({ errorText: toSafeErrorText(error) }, "Old kline cleanup pass crashed");
      });
    }, delayMs);
    passTimer.unref();
  }

  function start(): void {
    if (isRunning) {
      return;
    }

    isRunning = true;
    runNumber += 1;
    schedulePass(runNumber, firstPassDelayMs);
  }

  function stop(): void {
    isRunning = false;

    if (passTimer !== null) {
      clearTimeout(passTimer);
      passTimer = null;
    }

    if (pauseTimer !== null) {
      clearTimeout(pauseTimer);
      pauseTimer = null;
    }

    resumePause?.();
    resumePause = null;
  }

  return { start, stop };
}

export { createKlineRetentionCleaner };
