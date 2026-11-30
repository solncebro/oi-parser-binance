import { MINUTE_MS } from "../shared/time.js";
import type {
  CreateDataLagMonitorArgs,
  DataLagMonitor,
  DataLagVerdict,
  EvaluateDataLagInput,
  LatestRowTimes,
  SymbolLag,
} from "./dataLagMonitor.types.js";

const DEFAULT_INTERVAL_MS = MINUTE_MS;
const MIN_UPTIME_MS = 10 * MINUTE_MS;
const MISSING_SYMBOL_LAG_MS = 10 * MINUTE_MS;
const MEDIAN_LIMIT_MS = 2 * MINUTE_MS;
const LAGGARD_LAG_MS = 5 * MINUTE_MS;
const LAGGARD_MIN_COUNT = 3;
const LAGGARD_SHARE = 0.02;
const WORST_LIST_SIZE = 5;
const MAX_ERROR_TEXT_LENGTH = 200;
const CONNECTION_STRING_PATTERN = /postgres(ql)?:\/\/\S+/gi;

function toSafeErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);

  return text.replace(CONNECTION_STRING_PATTERN, "postgres://***").slice(0, MAX_ERROR_TEXT_LENGTH);
}

function computeMedian(sortedValueList: number[]): number {
  const middleIndex = Math.floor(sortedValueList.length / 2);
  const upperValue = sortedValueList[middleIndex] ?? 0;

  if (sortedValueList.length % 2 === 1) {
    return upperValue;
  }

  return Math.floor((upperValue + (sortedValueList[middleIndex - 1] ?? 0)) / 2);
}

function evaluateDataLag(input: EvaluateDataLagInput): DataLagVerdict {
  const { latestRowTimes, symbolCount } = input;
  const symbolLagList: SymbolLag[] = latestRowTimes.rowList.map((row) => ({
    symbol: row.symbol,
    lagMs: Math.max(0, latestRowTimes.serverNowMs - row.lastTimeMs),
  }));
  const missingCount = Math.max(0, symbolCount - symbolLagList.length);
  const lagList = [
    ...symbolLagList.map((symbolLag) => symbolLag.lagMs),
    ...Array.from({ length: missingCount }, () => MISSING_SYMBOL_LAG_MS),
  ].sort((left, right) => left - right);

  if (lagList.length === 0) {
    return { isProblem: false, medianLagMs: 0, laggardCount: 0, worstList: [] };
  }

  const medianLagMs = computeMedian(lagList);
  const laggardCount = lagList.filter((lagMs) => lagMs > LAGGARD_LAG_MS).length;
  const worstList = [...symbolLagList]
    .sort((left, right) => right.lagMs - left.lagMs || left.symbol.localeCompare(right.symbol))
    .slice(0, WORST_LIST_SIZE);
  const isProblem =
    medianLagMs > MEDIAN_LIMIT_MS || laggardCount > Math.max(LAGGARD_MIN_COUNT, LAGGARD_SHARE * symbolCount);

  return { isProblem, medianLagMs, laggardCount, worstList };
}

function createDataLagMonitor(args: CreateDataLagMonitorArgs): DataLagMonitor {
  const { readLatestRowTimeList, getSymbolCount, getUptimeMs, healthMonitor, logger } = args;
  const intervalMs = args.intervalMs ?? DEFAULT_INTERVAL_MS;
  let timer: NodeJS.Timeout | null = null;
  let isRunning = false;

  async function readOrSkip(): Promise<LatestRowTimes | null> {
    try {
      return await readLatestRowTimeList();
    } catch (error) {
      logger.warn({ errorText: toSafeErrorText(error) }, "data lag check skipped: the latest rows could not be read");

      return null;
    }
  }

  async function runCheck(): Promise<void> {
    if (getUptimeMs() < MIN_UPTIME_MS) {
      return;
    }

    const latestRowTimes = await readOrSkip();

    if (latestRowTimes === null || !isRunning) {
      return;
    }

    healthMonitor.handleDataLag(evaluateDataLag({ latestRowTimes, symbolCount: getSymbolCount() }));
  }

  function schedule(): void {
    timer = setTimeout(runPass, intervalMs);
    timer.unref();
  }

  function runPass(): void {
    schedule();
    runCheck().catch((error: unknown) => {
      logger.error({ errorText: toSafeErrorText(error) }, "data lag check failed");
    });
  }

  function start(): void {
    if (isRunning) {
      return;
    }

    isRunning = true;
    schedule();
  }

  function stop(): void {
    isRunning = false;

    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return { start, stop };
}

export { createDataLagMonitor, evaluateDataLag };
