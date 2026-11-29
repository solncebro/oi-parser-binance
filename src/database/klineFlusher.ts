import type { KlineWriteResult, MinuteKlineChange } from "../shared/oiParser.types.js";
import type { CreateKlineFlusherArgs, KlineFlusher } from "./klineFlusher.types.js";

const WRITE_STALL_REPORT_MS = 60_000;

function runHandlerSafely(handler: () => void): void {
  try {
    handler();
  } catch {
    return;
  }
}

function createKlineFlusher(args: CreateKlineFlusherArgs): KlineFlusher {
  const { buffer, writer, flushIntervalMs, events } = args;
  let timer: NodeJS.Timeout | null = null;
  let stallTimer: NodeJS.Timeout | null = null;
  let runningFlush: Promise<void> | null = null;
  let stopPromise: Promise<void> | null = null;
  let isStarted = false;

  function reportFailure(error: unknown): void {
    runHandlerSafely(() => {
      events.onWriteFailed(error);
    });
  }

  function takeChangeList(): MinuteKlineChange[] | null {
    try {
      return buffer.takeAll();
    } catch (error) {
      reportFailure(error);

      return null;
    }
  }

  function restoreChangeList(changeList: MinuteKlineChange[]): void {
    try {
      buffer.restoreChangeList(changeList);
    } catch (error) {
      reportFailure(error);
    }
  }

  function startStallWatch(): void {
    const startedAt = Date.now();

    stallTimer = setInterval(() => {
      const runningSeconds = Math.floor((Date.now() - startedAt) / 1000);

      reportFailure(new Error(`Database write has been running for ${String(runningSeconds)} s`));
    }, WRITE_STALL_REPORT_MS);
  }

  function stopStallWatch(): void {
    if (stallTimer !== null) {
      clearInterval(stallTimer);
      stallTimer = null;
    }
  }

  async function writeOnce(changeList: MinuteKlineChange[]): Promise<void> {
    let result: KlineWriteResult;

    startStallWatch();

    try {
      result = await writer.writeChangeList(changeList);
    } catch (error) {
      restoreChangeList(changeList);
      reportFailure(error);

      return;
    } finally {
      stopStallWatch();
    }

    runHandlerSafely(() => {
      events.onWriteSucceeded(result);
    });
  }

  async function flushOnce(): Promise<void> {
    const changeList = takeChangeList();

    if (changeList === null || changeList.length === 0) {
      return;
    }

    await writeOnce(changeList);
  }

  function scheduleNextFlush(): void {
    timer = setTimeout(runScheduledFlush, flushIntervalMs);
  }

  function runScheduledFlush(): void {
    timer = null;
    runningFlush = flushOnce().finally(() => {
      runningFlush = null;

      if (stopPromise === null) {
        scheduleNextFlush();
      }
    });
  }

  async function stopLoop(): Promise<void> {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }

    stopStallWatch();

    if (runningFlush !== null) {
      await runningFlush;
    }

    await flushOnce();
  }

  function start(): void {
    if (stopPromise !== null) {
      throw new Error("Kline flusher cannot be started after it was stopped");
    }

    if (isStarted) {
      return;
    }

    isStarted = true;
    scheduleNextFlush();
  }

  function stop(): Promise<void> {
    stopPromise ??= stopLoop();

    return stopPromise;
  }

  return { start, stop };
}

export { createKlineFlusher };
