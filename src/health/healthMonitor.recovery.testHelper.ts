import { vi } from "vitest";

import { AlertDecisionEnum } from "../shared/oiParser.types.js";
import type { Alert } from "../shared/oiParser.types.js";
import { createHealthMonitor } from "./healthMonitor.js";
import type { DiskFreePercentReader } from "./healthMonitor.types.js";
import type { RecoveryHarness, RecoveryHarnessArgs } from "./healthMonitor.recovery.testHelper.types.js";
import { createMemoryLogger } from "./memoryLogger.testHelper.js";
import type { MinuteSummary, MinuteSummarySnapshot } from "./minuteSummary.types.js";

const OBSERVATION_GAP_LIMIT_MS = 30_000;

function createSnapshot(pollGapP99Ms: number | null): MinuteSummarySnapshot {
  return {
    request: {
      count: 0,
      countByOutcome: {},
      countByAddress: {},
      maxUsedWeightByAddress: {},
      duration: { medianMs: null, p95Ms: null },
      durationMaxMs: null,
    },
    sample: {
      newValueCount: 0,
      unchangedCount: 0,
      valueChangedWithSameTimeCount: 0,
      klineChangeCount: 0,
      filledMinuteCount: 0,
      maxPollGapMs: null,
      pollGapP99Ms,
      valueAge: { medianMs: null, p95Ms: null },
      minuteLateness: { medianMs: null, p95Ms: null },
      newMinuteValueAge: { medianMs: null, p95Ms: null },
      newMinuteValueCoinCount: 0,
    },
    sweep: {
      completedCount: 0,
      skippedByPauseCount: 0,
      carriedOverCount: 0,
      sweepDuration: { maxMs: null, p95Ms: null },
    },
    write: {
      count: 0,
      failureCount: 0,
      upsertRowCount: 0,
      updateOnlyRowCount: 0,
      durationMaxMs: null,
      durationP95Ms: null,
    },
    context: { symbolCount: 1, pendingRowCount: 0, activeAddressCount: 1, pausedAddressList: [] },
  };
}

function createRecoveryHarness(args: RecoveryHarnessArgs): RecoveryHarness {
  const alertList: Alert[] = [];
  const resetKeyList: string[] = [];
  let pollGapP99Ms: number | null = null;
  const summary: MinuteSummary = {
    recordRequest: vi.fn(),
    recordSampleOutcome: vi.fn(),
    recordWrite: vi.fn(),
    recordWriteFailure: vi.fn(),
    recordSweepResult: vi.fn(),
    recordSweepCarriedOver: vi.fn(),
    recordSweepDuration: vi.fn(),
    takeSnapshot: () => createSnapshot(pollGapP99Ms),
  };
  const readDiskFreePercent = vi.fn<DiskFreePercentReader>(() => Promise.resolve(80));
  const monitor = createHealthMonitor({
    summary,
    alertSender: args.alertSender ?? {
      sendAlert: (alert, onDelivered) => {
        alertList.push(alert);
        onDelivered?.();

        return AlertDecisionEnum.Sent;
      },
      resetKey: (key) => {
        resetKeyList.push(key);
      },
    },
    logger: createMemoryLogger().logger,
    appVersion: "1.2.3",
    heartbeatFilePath: args.heartbeatFilePath,
    getSummaryContext: () => createSnapshot(null).context,
    readDiskFreePercent,
    observationGapLimitMs: OBSERVATION_GAP_LIMIT_MS,
  });

  return {
    monitor,
    alertList,
    resetKeyList,
    readDiskFreePercent,
    setPollGapP99Ms: (value) => {
      pollGapP99Ms = value;
    },
  };
}

export { createRecoveryHarness };
