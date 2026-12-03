import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AlertDecisionEnum } from "../shared/oiParser.types.js";
import type { Alert } from "../shared/oiParser.types.js";
import { createHealthMonitor } from "./healthMonitor.js";
import type { HealthMonitor } from "./healthMonitor.types.js";
import { createMemoryLogger } from "./memoryLogger.testHelper.js";
import type { MemoryLogger } from "./memoryLogger.testHelper.types.js";

const START_TIME = 1_795_850_000_000;
const FIVE_MINUTES_MS = 300_000;
const SKIP_MESSAGE = "clock drift measurement skipped, the time request was too slow";

function buildDriftText(driftMs: number, uncertaintyMs: number): string {
  return `Server clock differs from the exchange by ${String(driftMs)} ms (limit 250 ms, measurement error up to ${String(uncertaintyMs)} ms)`;
}

describe("health monitor: clock drift measurement error", () => {
  let directoryPath = "";
  let alertList: Alert[];
  let memoryLogger: MemoryLogger;
  let monitor: HealthMonitor;

  function listSkipRecords(): unknown[] {
    return memoryLogger.recordList.filter((record) => record.msg === SKIP_MESSAGE);
  }

  function listTexts(): string[] {
    return alertList.map((alert) => alert.text);
  }

  beforeEach(async () => {
    directoryPath = await mkdtemp(path.join(tmpdir(), "oi-clock-drift-"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(START_TIME);
    alertList = [];
    memoryLogger = createMemoryLogger();
    monitor = createHealthMonitor({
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
      alertSender: {
        sendAlert: (alert, onDelivered) => {
          alertList.push(alert);
          onDelivered?.();

          return AlertDecisionEnum.Sent;
        },
        resetKey: vi.fn(),
      },
      logger: memoryLogger.logger,
      appVersion: "1.2.3",
      heartbeatFilePath: path.join(directoryPath, "heartbeat"),
      getSummaryContext: () => ({ symbolCount: 1, pendingRowCount: 0, activeAddressCount: 1, pausedAddressList: [] }),
      readDiskFreePercent: () => Promise.resolve(80),
      observationGapLimitMs: 30_000,
    });
  });

  afterEach(async () => {
    monitor.stop();
    vi.useRealTimers();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    await rm(directoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it("skips a drift that the slow request could explain: no alert, no problem, a log record", () => {
    monitor.handleClockDrift({ driftMs: 636, uncertaintyMs: 674 });

    expect(alertList).toEqual([]);
    expect(monitor.getActiveProblemList()).toEqual([]);
    expect(listSkipRecords()).toHaveLength(1);
  });

  it("alerts with the measurement error in the text when the drift exceeds the limit even after the error", () => {
    monitor.handleClockDrift({ driftMs: 636, uncertaintyMs: 40 });

    expect(alertList).toHaveLength(1);
    expect(alertList[0]?.key).toBe("clock-drift");
    expect(alertList[0]?.text).toBe(buildDriftText(636, 40));
    expect(listSkipRecords()).toHaveLength(0);
  });

  it("alerts for a negative drift with the absolute value in the text", () => {
    monitor.handleClockDrift({ driftMs: -400, uncertaintyMs: 100 });

    expect(listTexts()).toEqual([buildDriftText(400, 100)]);
  });

  it("skips at the boundary 290 ms with the error 40 ms and alerts at 291 ms", () => {
    monitor.handleClockDrift({ driftMs: 290, uncertaintyMs: 40 });

    expect(alertList).toEqual([]);
    expect(listSkipRecords()).toHaveLength(1);

    monitor.handleClockDrift({ driftMs: 291, uncertaintyMs: 40 });

    expect(listTexts()).toEqual([buildDriftText(291, 40)]);
  });

  it("treats 250 ms as the norm without a skip record and alerts at 251 ms", () => {
    monitor.handleClockDrift({ driftMs: 250, uncertaintyMs: 0 });

    expect(alertList).toEqual([]);
    expect(listSkipRecords()).toHaveLength(0);

    monitor.handleClockDrift({ driftMs: 251, uncertaintyMs: 0 });

    expect(listTexts()).toEqual([buildDriftText(251, 0)]);
  });

  it("does not count skipped measurements as the norm: the problem stays active", () => {
    monitor.handleClockDrift({ driftMs: 400, uncertaintyMs: 10 });

    for (let step = 1; step <= 4; step += 1) {
      vi.setSystemTime(START_TIME + step * FIVE_MINUTES_MS);
      monitor.handleClockDrift({ driftMs: 400, uncertaintyMs: 200 });
    }

    expect(monitor.getActiveProblemList().map((problem) => problem.key)).toEqual(["clock-drift"]);
    expect(listTexts().filter((text) => text.startsWith("Resolved"))).toEqual([]);
    expect(listSkipRecords()).toHaveLength(4);
  });

  it("does not reset the norm countdown with a skipped measurement", () => {
    monitor.handleClockDrift({ driftMs: 400, uncertaintyMs: 10 });
    vi.setSystemTime(START_TIME + FIVE_MINUTES_MS);
    monitor.handleClockDrift({ driftMs: 10, uncertaintyMs: 5 });
    vi.setSystemTime(START_TIME + 2 * FIVE_MINUTES_MS);
    monitor.handleClockDrift({ driftMs: 400, uncertaintyMs: 200 });
    vi.setSystemTime(START_TIME + 3 * FIVE_MINUTES_MS);
    monitor.handleClockDrift({ driftMs: 10, uncertaintyMs: 5 });

    expect(monitor.getActiveProblemList()).toEqual([]);
    expect(listTexts().filter((text) => text.startsWith("Resolved: Clock drift"))).toHaveLength(1);
  });
});
