import { vi } from "vitest";

import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import { createAlertSender } from "../telegram/alertSender.js";
import { createScriptedTransport } from "../telegram/alertSender.rules.testHelper.js";
import { createHealthMonitor } from "./healthMonitor.js";
import type { FlickerResult, RunFlickerArgs, TimedMessage } from "./healthMonitor.flicker.testHelper.types.js";
import { createMemoryLogger } from "./memoryLogger.testHelper.js";

const STEP_MS = 5000;
const FIRST_BAD_AT_MS = 120_000;
const HEADER_PATTERN = /^\[oi-parser-binance\] \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\n/;
const GOOD_DISK_PERCENT = 80;
const BAD_DISK_PERCENT = 10;

async function runFlicker(args: RunFlickerArgs): Promise<FlickerResult> {
  const { kind, periodMs, badMs, durationMs, heartbeatFilePath } = args;
  const startedAt = Date.now();
  const scripted = createScriptedTransport();
  const sender = createAlertSender({
    logger: createMemoryLogger().logger,
    transport: scripted.transport,
  });
  const isBadAt = (atMs: number): boolean =>
    atMs - startedAt >= FIRST_BAD_AT_MS && (atMs - startedAt) % periodMs < badMs;
  const monitor = createHealthMonitor({
    summary: {
      recordRequest: vi.fn(),
      recordSampleOutcome: vi.fn(),
      recordWrite: vi.fn(),
      recordWriteFailure: vi.fn(),
      recordSweepResult: vi.fn(),
      recordSweepCarriedOver: vi.fn(),
      recordSweepDuration: vi.fn(),
      takeSnapshot: vi.fn(),
    },
    alertSender: sender,
    logger: createMemoryLogger().logger,
    appVersion: "1.2.3",
    heartbeatFilePath,
    getSummaryContext: () => ({ symbolCount: 1, pendingRowCount: 0, activeAddressCount: 1, pausedAddressList: [] }),
    readDiskFreePercent: () =>
      Promise.resolve(kind === "disk" && isBadAt(Date.now()) ? BAD_DISK_PERCENT : GOOD_DISK_PERCENT),
    observationGapLimitMs: 30_000,
  });
  let episodeCount = 0;
  let wasBad = false;

  monitor.start();

  for (let elapsedMs = 0; elapsedMs < durationMs; elapsedMs += STEP_MS) {
    const isBad = isBadAt(Date.now());

    if (isBad && !wasBad) {
      episodeCount += 1;
    }

    wasBad = isBad;

    if (kind === "disk" || !isBad) {
      monitor.handleRequestFinished({
        sourceAddress: "10.0.0.1",
        outcome: ExchangeOutcomeEnum.Ok,
        httpStatus: 200,
        usedWeight: null,
        durationMs: 10,
      });
    }

    await vi.advanceTimersByTimeAsync(STEP_MS);
    await sender.drain();
  }

  monitor.stop();
  await sender.drain();

  const messageList: TimedMessage[] = scripted.attemptList.map((attempt) => ({
    atMs: attempt.atMs - startedAt,
    text: attempt.text.replace(HEADER_PATTERN, ""),
  }));

  return { messageList, episodeCount };
}

export { runFlicker };
