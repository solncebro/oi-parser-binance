import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AddressPauseReasonEnum, ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { AddressStateChange, RequestReport } from "../shared/oiParser.types.js";
import { formatUtcTimestamp } from "../shared/time.js";
import { createAlertSender } from "../telegram/alertSender.js";
import { createScriptedTransport } from "../telegram/alertSender.rules.testHelper.js";
import type { DataLagVerdict } from "./dataLagMonitor.types.js";
import { createHealthMonitor } from "./healthMonitor.js";
import { createRecoveryHarness } from "./healthMonitor.recovery.testHelper.js";
import type { RealMonitor, RecoveryHarness } from "./healthMonitor.recovery.testHelper.types.js";
import { createMemoryLogger } from "./memoryLogger.testHelper.js";
import { ROUND_POLL_PLAN } from "./pollPlan.testHelper.js";

const START_TIME = 1_795_850_000_000;
const ADDRESS = "10.0.0.2";

function buildHeader(timeMs: number): string {
  return `[oi-parser-binance] ${formatUtcTimestamp(timeMs)}\n`;
}

function buildResolvedText(title: string, sinceMs: number, lastedText: string): string {
  return `Resolved: ${title} (since ${formatUtcTimestamp(sinceMs)}, lasted ${lastedText})`;
}

function createAddressChange(overrides: Partial<AddressStateChange>): AddressStateChange {
  return {
    sourceAddress: ADDRESS,
    reason: AddressPauseReasonEnum.RateLimited,
    pausedUntil: null,
    isResumed: false,
    detail: null,
    ...overrides,
  };
}

function createOkReport(): RequestReport {
  return {
    sourceAddress: "10.0.0.1",
    outcome: ExchangeOutcomeEnum.Ok,
    httpStatus: 200,
    usedWeight: null,
    durationMs: 10,
  };
}

function createVerdict(overrides: Partial<DataLagVerdict>): DataLagVerdict {
  return {
    isProblem: true,
    medianLagMs: 400_000,
    laggardCount: 12,
    worstList: [
      { symbol: "AAAUSDT", lagMs: 900_000 },
      { symbol: "BBBUSDT", lagMs: 7_500_000 },
    ],
    ...overrides,
  };
}

describe("health monitor: problems and recoveries", () => {
  let directoryPath = "";
  let harness: RecoveryHarness;

  function createRealMonitor(heartbeatName: string): RealMonitor {
    const scripted = createScriptedTransport();
    const sender = createAlertSender({
      logger: createMemoryLogger().logger,
      transport: scripted.transport,
    });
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
      heartbeatFilePath: path.join(directoryPath, heartbeatName),
      getSummaryContext: () => ({ symbolCount: 1, pendingRowCount: 0, activeAddressCount: 1, pausedAddressList: [] }),
      readDiskFreePercent: () => Promise.resolve(80),
      observationGapLimitMs: 30_000,
    });

    return { monitor, sender, scripted };
  }

  function listAllTexts(): string[] {
    return harness.alertList.map((alert) => alert.text);
  }

  function listTexts(): string[] {
    return listAllTexts().filter((text) => !text.startsWith("No successful exchange responses"));
  }

  beforeEach(async () => {
    directoryPath = await mkdtemp(path.join(tmpdir(), "oi-recovery-"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(START_TIME);
    harness = createRecoveryHarness({ heartbeatFilePath: path.join(directoryPath, "heartbeat") });
  });

  afterEach(async () => {
    harness.monitor.stop();
    vi.useRealTimers();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    await rm(directoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  describe("address pause", () => {
    it("reports the pause and, when the address resumes, the recovery with the duration", () => {
      harness.monitor.handleAddressStateChanged(createAddressChange({}));
      vi.setSystemTime(START_TIME + 42_000);
      harness.monitor.handleAddressStateChanged(createAddressChange({ isResumed: true }));

      expect(listTexts()).toEqual([
        `Address ${ADDRESS} paused: rateLimited`,
        buildResolvedText(`Address ${ADDRESS} paused`, START_TIME, "42 s"),
      ]);
      expect(harness.alertList[1]).toEqual({
        key: `resolved:address:${ADDRESS}`,
        text: buildResolvedText(`Address ${ADDRESS} paused`, START_TIME, "42 s"),
        minRepeatIntervalMs: 0,
        isRoutine: true,
        occurredAtMs: START_TIME + 42_000,
      });
      expect(harness.resetKeyList).toEqual([]);
      expect(harness.monitor.getActiveProblemList()).toEqual([]);
    });

    it("keeps the alert key and text of the pause as before", () => {
      harness.monitor.handleAddressStateChanged(
        createAddressChange({ reason: AddressPauseReasonEnum.Banned, pausedUntil: START_TIME + 600_000 }),
      );

      expect(harness.alertList[0]).toEqual({
        key: `address:${ADDRESS}:banned`,
        text: `Address ${ADDRESS} paused: banned until ${formatUtcTimestamp(START_TIME + 600_000)}`,
        minRepeatIntervalMs: 60_000,
      });
      expect(harness.monitor.getActiveProblemList()).toEqual([
        {
          key: `address:${ADDRESS}`,
          title: `Address ${ADDRESS} paused`,
          text: harness.alertList[0]?.text,
          sinceMs: START_TIME,
        },
      ]);
    });

    it("sends no recovery for a short pause caused by the weight threshold and tracks no problem", () => {
      harness.monitor.handleAddressStateChanged(
        createAddressChange({ reason: AddressPauseReasonEnum.WeightThreshold }),
      );

      expect(harness.monitor.getActiveProblemList()).toEqual([]);

      harness.monitor.handleAddressStateChanged(createAddressChange({ isResumed: true }));

      expect(listTexts()).toEqual([`Address ${ADDRESS} paused: weightThreshold`]);
      expect(harness.monitor.getRecentEventList(10)).toEqual([]);
    });

    it("sends no recovery for an address that is missing on the interfaces", () => {
      harness.monitor.handleAddressStateChanged(
        createAddressChange({ reason: AddressPauseReasonEnum.MissingOnInterface }),
      );
      harness.monitor.handleAddressStateChanged(
        createAddressChange({ isResumed: true, reason: AddressPauseReasonEnum.MissingOnInterface }),
      );

      expect(listTexts()).toHaveLength(2);
      expect(listTexts()[0]).toBe(`Address ${ADDRESS} is not present on the network interfaces and is skipped`);
      expect(listTexts()[1]).toBe(buildResolvedText(`Address ${ADDRESS} paused`, START_TIME, "0 s"));
    });
  });

  describe("exchange silence", () => {
    it("reports the silence and, after a minute of continuous successful responses, the recovery", async () => {
      harness.monitor.start();
      await vi.advanceTimersByTimeAsync(35_000);

      expect(listAllTexts()).toEqual(["No successful exchange responses for 35 s"]);
      expect(harness.alertList[0]?.minRepeatIntervalMs).toBe(60_000);

      for (let step = 0; step < 6; step += 1) {
        harness.monitor.handleRequestFinished(createOkReport());
        await vi.advanceTimersByTimeAsync(10_000);
      }

      expect(listAllTexts()).toEqual(["No successful exchange responses for 35 s"]);

      harness.monitor.handleRequestFinished(createOkReport());

      expect(listAllTexts()).toEqual([
        "No successful exchange responses for 35 s",
        buildResolvedText("Exchange silent", START_TIME + 35_000, "1 min"),
      ]);
    });

    it("does not treat responses with other outcomes as the end of the silence", async () => {
      harness.monitor.start();
      await vi.advanceTimersByTimeAsync(35_000);
      harness.monitor.handleRequestFinished({ ...createOkReport(), outcome: ExchangeOutcomeEnum.Failed });
      await vi.advanceTimersByTimeAsync(120_000);
      harness.monitor.handleRequestFinished({ ...createOkReport(), outcome: ExchangeOutcomeEnum.Failed });

      expect(listAllTexts().some((text) => text.startsWith("Resolved"))).toBe(false);
    });
  });

  describe("database writes", () => {
    it("reports the failure and, after a minute of successful writes, the recovery", () => {
      harness.monitor.handleWriteFailed(new Error("connection lost"));
      harness.monitor.handleWriteSucceeded({ upsertRowCount: 1, updateOnlyRowCount: 0, durationMs: 5 });
      vi.setSystemTime(START_TIME + 59_999);
      harness.monitor.handleWriteSucceeded({ upsertRowCount: 1, updateOnlyRowCount: 0, durationMs: 5 });

      expect(listTexts()).toEqual(["Database write failed: connection lost"]);

      vi.setSystemTime(START_TIME + 60_000);
      harness.monitor.handleWriteSucceeded({ upsertRowCount: 1, updateOnlyRowCount: 0, durationMs: 5 });

      expect(listTexts()).toEqual([
        "Database write failed: connection lost",
        buildResolvedText("Database writes failing", START_TIME, "1 min"),
      ]);
    });
  });

  describe("database not ready", () => {
    it("reports it and, once the application says the database is ready, the recovery", () => {
      harness.monitor.handleDatabaseNotReady(new Error("connection refused"));
      vi.setSystemTime(START_TIME + 125_000);
      harness.monitor.handleDatabaseReady();

      expect(listTexts()).toEqual([
        "Database is not ready at start: connection refused. Waiting",
        buildResolvedText("Database not ready", START_TIME, "2 min"),
      ]);
    });
  });

  describe("disk space", () => {
    it("reports low space and the recovery after ten minutes of enough space", async () => {
      harness.readDiskFreePercent.mockResolvedValue(12.34);
      harness.monitor.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(listTexts()).toEqual(["Disk free space is 12.3% (limit 20%)"]);

      harness.readDiskFreePercent.mockResolvedValue(55);
      await vi.advanceTimersByTimeAsync(600_000);

      expect(listTexts()).toEqual(["Disk free space is 12.3% (limit 20%)"]);

      await vi.advanceTimersByTimeAsync(300_000);

      expect(listTexts()).toEqual([
        "Disk free space is 12.3% (limit 20%)",
        buildResolvedText("Low disk space", START_TIME, "15 min"),
      ]);
    });

    it("treats exactly 20% as normal", async () => {
      harness.readDiskFreePercent.mockResolvedValue(10);
      harness.monitor.start();
      await vi.advanceTimersByTimeAsync(0);
      harness.readDiskFreePercent.mockResolvedValue(20);
      await vi.advanceTimersByTimeAsync(900_000);

      expect(listTexts().at(-1)).toBe(buildResolvedText("Low disk space", START_TIME, "15 min"));
    });
  });

  describe("clock drift", () => {
    it("reports the drift and the recovery when the drift is back within the limit", () => {
      harness.monitor.handleClockDrift({ driftMs: -400, uncertaintyMs: 0 });
      vi.setSystemTime(START_TIME + 300_000);
      harness.monitor.handleClockDrift({ driftMs: 250, uncertaintyMs: 0 });

      expect(listTexts()).toEqual([
        "Server clock differs from the exchange by 400 ms (limit 250 ms, measurement error up to 0 ms)",
      ]);

      vi.setSystemTime(START_TIME + 899_999);
      harness.monitor.handleClockDrift({ driftMs: 250, uncertaintyMs: 0 });

      expect(listTexts()).toHaveLength(1);

      vi.setSystemTime(START_TIME + 900_000);
      harness.monitor.handleClockDrift({ driftMs: 250, uncertaintyMs: 0 });

      expect(listTexts()).toEqual([
        "Server clock differs from the exchange by 400 ms (limit 250 ms, measurement error up to 0 ms)",
        buildResolvedText("Clock drift", START_TIME, "15 min"),
      ]);
    });
  });

  describe("polling gap", () => {
    it("reports the gap and, after five consecutive normal summaries, the recovery", async () => {
      harness.setPollGapP99Ms(45_000);
      harness.monitor.start();
      await vi.advanceTimersByTimeAsync(40_000);

      expect(listTexts()).toEqual([
        "Polling gap (99th percentile 45 s) exceeds the observation limit 30 s: kline rows are not created for affected symbols",
      ]);

      harness.setPollGapP99Ms(1000);
      await vi.advanceTimersByTimeAsync(240_000);

      expect(listTexts()).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(60_000);

      expect(listTexts()).toHaveLength(2);
      expect(listTexts()[1]).toBe(buildResolvedText("Polling gap", START_TIME + 40_000, "5 min"));
    });

    it("needs the five normal summaries to be consecutive: a bad summary in between starts the count again", async () => {
      harness.setPollGapP99Ms(45_000);
      harness.monitor.start();
      await vi.advanceTimersByTimeAsync(40_000);
      harness.setPollGapP99Ms(1000);
      await vi.advanceTimersByTimeAsync(240_000);
      harness.setPollGapP99Ms(45_000);
      await vi.advanceTimersByTimeAsync(60_000);
      harness.setPollGapP99Ms(1000);
      await vi.advanceTimersByTimeAsync(240_000);

      expect(listTexts().filter((text) => text.startsWith("Resolved"))).toEqual([]);

      await vi.advanceTimersByTimeAsync(60_000);

      expect(listTexts().filter((text) => text.startsWith("Resolved"))).toEqual([
        buildResolvedText("Polling gap", START_TIME + 40_000, "10 min"),
      ]);
    });

    it("ignores a summary without data: it neither ends the problem nor counts as normal", async () => {
      harness.setPollGapP99Ms(45_000);
      harness.monitor.start();
      await vi.advanceTimersByTimeAsync(40_000);
      harness.setPollGapP99Ms(1000);
      await vi.advanceTimersByTimeAsync(60_000);
      harness.setPollGapP99Ms(null);
      await vi.advanceTimersByTimeAsync(300_000);

      expect(listTexts().filter((text) => text.startsWith("Resolved"))).toEqual([]);

      harness.setPollGapP99Ms(1000);
      await vi.advanceTimersByTimeAsync(180_000);

      expect(listTexts().filter((text) => text.startsWith("Resolved"))).toEqual([]);

      await vi.advanceTimersByTimeAsync(60_000);

      expect(listTexts().filter((text) => text.startsWith("Resolved"))).toHaveLength(1);
    });
  });

  describe("address pause not stored", () => {
    it("reports it and, when the pause is stored, the recovery", () => {
      harness.monitor.handlePauseSaveFailed("10.0.0.3", new Error("disk full"));
      vi.setSystemTime(START_TIME + 15_000);
      harness.monitor.handlePauseSaved("10.0.0.3");

      expect(listTexts()).toEqual([
        "Could not store the pause of address 10.0.0.3: disk full. A restart may send requests to a blocked address",
        buildResolvedText("Address pause not stored: 10.0.0.3", START_TIME, "15 s"),
      ]);
    });

    it("does not end the problem of another address", () => {
      harness.monitor.handlePauseSaveFailed("10.0.0.3", new Error("disk full"));
      harness.monitor.handlePauseSaved("10.0.0.4");

      expect(listTexts()).toHaveLength(1);
      expect(harness.monitor.getActiveProblemList().map((problem) => problem.key)).toEqual([
        "pause-save-failed:10.0.0.3",
      ]);
    });
  });

  describe("data lag", () => {
    it("reports the lag with the worst coins and the recovery after two minutes of normal verdicts", () => {
      harness.monitor.handleDataLag(createVerdict({}));

      expect(listTexts()).toEqual([
        "Data lag: median 6 min, 12 coins behind more than 5 min (worst: AAAUSDT 15 min, BBBUSDT 2 h 5 min)",
      ]);
      expect(harness.alertList[0]).toEqual({
        key: "data-lag",
        text: listTexts()[0],
        minRepeatIntervalMs: 600_000,
      });

      const normalVerdict = createVerdict({ isProblem: false, laggardCount: 0, worstList: [] });

      harness.monitor.handleDataLag(normalVerdict);
      vi.setSystemTime(START_TIME + 60_000);
      harness.monitor.handleDataLag(normalVerdict);

      expect(listTexts()).toHaveLength(1);

      vi.setSystemTime(START_TIME + 120_000);
      harness.monitor.handleDataLag(normalVerdict);

      expect(listTexts()[1]).toBe(buildResolvedText("Data lag", START_TIME, "2 min"));
    });

    it("omits the list of coins when none is known", () => {
      harness.monitor.handleDataLag(createVerdict({ worstList: [] }));

      expect(listTexts()).toEqual(["Data lag: median 6 min, 12 coins behind more than 5 min"]);
    });
  });

  describe("no flicker", () => {
    it("gives one message about the problem and none about the recovery when the problem returns during confirmation", async () => {
      const { monitor, sender, scripted } = createRealMonitor("heartbeat-flicker");
      const okResult = { upsertRowCount: 1, updateOnlyRowCount: 0, durationMs: 5 };

      monitor.handleWriteFailed(new Error("connection lost"));
      await sender.drain();
      vi.setSystemTime(START_TIME + 10_000);
      monitor.handleWriteSucceeded(okResult);
      vi.setSystemTime(START_TIME + 20_000);
      monitor.handleWriteFailed(new Error("connection lost"));
      vi.setSystemTime(START_TIME + 30_000);
      monitor.handleWriteSucceeded(okResult);
      vi.setSystemTime(START_TIME + 80_000);
      monitor.handleWriteSucceeded(okResult);
      await sender.drain();

      expect(scripted.sendText.mock.calls.map((call) => call[0])).toEqual([
        `${buildHeader(START_TIME)}Database write failed: connection lost`,
      ]);
      expect(monitor.getActiveProblemList()).toHaveLength(1);
      expect(monitor.getRecentEventList(10).map((event) => event.kind)).toEqual(["raised"]);
    });

    it("does not suppress a new episode after a recovery of an episode that lasted 30 minutes", async () => {
      const { monitor, sender, scripted } = createRealMonitor("heartbeat-long");

      monitor.handleClockDrift({ driftMs: 400, uncertaintyMs: 0 });
      await sender.drain();
      vi.setSystemTime(START_TIME + 1_800_000);
      monitor.handleClockDrift({ driftMs: 400, uncertaintyMs: 0 });
      vi.setSystemTime(START_TIME + 1_860_000);
      monitor.handleClockDrift({ driftMs: 10, uncertaintyMs: 0 });
      vi.setSystemTime(START_TIME + 2_460_000);
      monitor.handleClockDrift({ driftMs: 10, uncertaintyMs: 0 });
      await sender.drain();
      vi.setSystemTime(START_TIME + 2_520_000);
      monitor.handleClockDrift({ driftMs: 500, uncertaintyMs: 0 });
      await sender.drain();

      expect(scripted.sendText.mock.calls.map((call) => call[0])).toEqual([
        `${buildHeader(START_TIME)}Server clock differs from the exchange by 400 ms (limit 250 ms, measurement error up to 0 ms)`,
        `${buildHeader(START_TIME + 2_460_000)}${buildResolvedText("Clock drift", START_TIME, "41 min")}`,
        `${buildHeader(START_TIME + 2_520_000)}Server clock differs from the exchange by 500 ms (limit 250 ms, measurement error up to 0 ms)`,
      ]);
    });

    it("keeps the repeat limit after a short episode and sends nothing about the suppressed next episode", async () => {
      const { monitor, sender, scripted } = createRealMonitor("heartbeat-short");

      monitor.handleClockDrift({ driftMs: 400, uncertaintyMs: 0 });
      await sender.drain();
      vi.setSystemTime(START_TIME + 60_000);
      monitor.handleClockDrift({ driftMs: 10, uncertaintyMs: 0 });
      vi.setSystemTime(START_TIME + 660_000);
      monitor.handleClockDrift({ driftMs: 10, uncertaintyMs: 0 });
      await sender.drain();
      vi.setSystemTime(START_TIME + 720_000);
      monitor.handleClockDrift({ driftMs: 500, uncertaintyMs: 0 });
      vi.setSystemTime(START_TIME + 780_000);
      monitor.handleClockDrift({ driftMs: 10, uncertaintyMs: 0 });
      vi.setSystemTime(START_TIME + 1_380_000);
      monitor.handleClockDrift({ driftMs: 10, uncertaintyMs: 0 });
      await sender.drain();

      expect(scripted.sendText.mock.calls.map((call) => call[0])).toEqual([
        `${buildHeader(START_TIME)}Server clock differs from the exchange by 400 ms (limit 250 ms, measurement error up to 0 ms)`,
        `${buildHeader(START_TIME + 660_000)}${buildResolvedText("Clock drift", START_TIME, "11 min")}`,
      ]);
      expect(monitor.getRecentEventList(10).map((event) => event.kind)).toEqual([
        "resolved",
        "raised",
        "resolved",
        "raised",
      ]);
    });
  });

  describe("problem list", () => {
    it("exposes active problems and recent events through the monitor", () => {
      harness.monitor.handleClockDrift({ driftMs: 400, uncertaintyMs: 0 });
      harness.monitor.handleDatabaseNotReady(new Error("down"));
      vi.setSystemTime(START_TIME + 1000);
      harness.monitor.handleClockDrift({ driftMs: 0, uncertaintyMs: 0 });
      vi.setSystemTime(START_TIME + 601_000);
      harness.monitor.handleClockDrift({ driftMs: 0, uncertaintyMs: 0 });

      expect(harness.monitor.getActiveProblemList().map((problem) => problem.key)).toEqual(["database-not-ready"]);
      expect(harness.monitor.getRecentEventList(2).map((event) => [event.kind, event.key])).toEqual([
        ["resolved", "clock-drift"],
        ["raised", "database-not-ready"],
      ]);
    });
  });

  describe("one-off alerts", () => {
    it("never create problems: buffer overflow, fatal error and start", () => {
      harness.monitor.handleBufferOverflow(5);
      harness.monitor.handleFatalError(new Error("boom"));
      harness.monitor.announceStarted({
        usableAddressList: ["10.0.0.1"],
        missingAddressList: [],
        symbolCount: 3,
        pollPlan: ROUND_POLL_PLAN,
      });

      expect(harness.monitor.getActiveProblemList()).toEqual([]);
      expect(listTexts()).toHaveLength(3);
    });
  });
});
