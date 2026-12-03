import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import {
  AddressPauseReasonEnum,
  AlertDecisionEnum,
  ExchangeOutcomeEnum,
  SweepResultEnum,
} from "../shared/oiParser.types.js";
import type { AddressStateChange, AlertSender, RequestReport } from "../shared/oiParser.types.js";
import { formatUtcTimestamp } from "../shared/time.js";
import { createAlertSender } from "../telegram/alertSender.js";
import {
  advanceTo,
  createScriptedTransport,
  listDeliveredOffsetList,
} from "../telegram/alertSender.rules.testHelper.js";
import { createHealthMonitor } from "./healthMonitor.js";
import type { CreateMonitorOverrides } from "./healthMonitor.testHelper.types.js";
import type { DiskFreePercentReader, HealthMonitor, SummaryContextProvider } from "./healthMonitor.types.js";
import { createMemoryLogger } from "./memoryLogger.testHelper.js";
import type { MinuteSummary, MinuteSummarySnapshot, SummaryContext } from "./minuteSummary.types.js";
import { ROUND_POLL_PLAN, SWEEP_POLL_PLAN } from "./pollPlan.testHelper.js";

const START_TIME = 1_795_850_000_000;
const CONTEXT: SummaryContext = { symbolCount: 3, pendingRowCount: 1, activeAddressCount: 2, pausedAddressList: [] };
const SNAPSHOT: MinuteSummarySnapshot = {
  request: {
    count: 1,
    countByOutcome: { ok: 1 },
    countByAddress: { "10.0.0.1": 1 },
    maxUsedWeightByAddress: {},
    duration: { medianMs: 1, p95Ms: 1 },
    durationMaxMs: 1,
  },
  sample: {
    newValueCount: 0,
    unchangedCount: 0,
    valueChangedWithSameTimeCount: 0,
    klineChangeCount: 0,
    filledMinuteCount: 0,
    maxPollGapMs: null,
    pollGapP99Ms: null,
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
  context: CONTEXT,
};
const INFO_LEVEL = 30;
const WARN_LEVEL = 40;
const ERROR_LEVEL = 50;
const FATAL_LEVEL = 60;
const DEBUG_LEVEL = 20;

function createFakeSummary() {
  const takeSnapshot = vi.fn((): MinuteSummarySnapshot => SNAPSHOT);
  const recordRequest = vi.fn();
  const recordSampleOutcome = vi.fn();
  const recordWrite = vi.fn();
  const recordWriteFailure = vi.fn();
  const recordSweepResult = vi.fn();
  const recordSweepCarriedOver = vi.fn();
  const recordSweepDuration = vi.fn();
  const summary: MinuteSummary = {
    recordRequest,
    recordSampleOutcome,
    recordWrite,
    recordWriteFailure,
    recordSweepResult,
    recordSweepCarriedOver,
    recordSweepDuration,
    takeSnapshot,
  };

  return {
    summary,
    takeSnapshot,
    recordRequest,
    recordSampleOutcome,
    recordWrite,
    recordWriteFailure,
    recordSweepResult,
    recordSweepCarriedOver,
    recordSweepDuration,
  };
}

function createRequestReport(outcome: ExchangeOutcomeEnum): RequestReport {
  return { sourceAddress: "10.0.0.1", outcome, httpStatus: 200, usedWeight: null, durationMs: 10 };
}

function createAddressChange(overrides: Partial<AddressStateChange>): AddressStateChange {
  return {
    sourceAddress: "10.0.0.2",
    reason: AddressPauseReasonEnum.RateLimited,
    pausedUntil: null,
    isResumed: false,
    detail: null,
    ...overrides,
  };
}

async function waitForFileContent(filePath: string, expectedContent: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const content = await readFile(filePath, "utf8").catch(() => "");

    if (content === expectedContent) {
      return;
    }

    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }

  throw new Error(`File ${filePath} never reached content ${expectedContent}`);
}

describe("createHealthMonitor", () => {
  let directoryPath = "";
  let heartbeatFilePath = "";
  let monitor: HealthMonitor | null = null;

  beforeEach(async () => {
    directoryPath = await mkdtemp(path.join(tmpdir(), "oi-monitor-"));
    heartbeatFilePath = path.join(directoryPath, "heartbeat");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(START_TIME);
  });

  afterEach(async () => {
    monitor?.stop();
    monitor = null;
    vi.useRealTimers();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    await rm(directoryPath, { recursive: true, force: true });
  });

  function createMonitor(overrides: CreateMonitorOverrides) {
    const memoryLogger = createMemoryLogger();
    const fakeSummary = createFakeSummary();
    const sendAlert = vi.fn<AlertSender["sendAlert"]>((_alert, onDelivered) => {
      onDelivered?.();

      return AlertDecisionEnum.Sent;
    });
    const resetKey = vi.fn<AlertSender["resetKey"]>();
    const readDiskFreePercent = vi.fn(overrides.readDiskFreePercent ?? (() => Promise.resolve(80)));
    const getSummaryContext = vi.fn(overrides.getSummaryContext ?? (() => CONTEXT));

    monitor = createHealthMonitor({
      summary: fakeSummary.summary,
      alertSender: overrides.alertSender ?? { sendAlert, resetKey },
      logger: memoryLogger.logger,
      appVersion: "1.2.3",
      heartbeatFilePath,
      getSummaryContext,
      readDiskFreePercent,
      observationGapLimitMs: overrides.observationGapLimitMs ?? 30_000,
      onMinuteSnapshot: overrides.onMinuteSnapshot,
    });

    return {
      monitor,
      sendAlert,
      resetKey,
      readDiskFreePercent,
      getSummaryContext,
      recordList: memoryLogger.recordList,
      takeSnapshot: fakeSummary.takeSnapshot,
      recordRequest: fakeSummary.recordRequest,
      recordSampleOutcome: fakeSummary.recordSampleOutcome,
      recordWrite: fakeSummary.recordWrite,
      recordWriteFailure: fakeSummary.recordWriteFailure,
      recordSweepResult: fakeSummary.recordSweepResult,
      recordSweepCarriedOver: fakeSummary.recordSweepCarriedOver,
      recordSweepDuration: fakeSummary.recordSweepDuration,
    };
  }

  describe("minute summary", () => {
    it("writes the summary at the minute boundary and again exactly one minute later", async () => {
      const { monitor: current, recordList, takeSnapshot, getSummaryContext } = createMonitor({});

      current.start();
      await vi.advanceTimersByTimeAsync(39_999);

      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(1);

      const firstList = recordList.filter((record) => record.msg === "minute summary");

      expect(firstList).toHaveLength(1);
      expect(firstList[0]).toMatchObject({ level: INFO_LEVEL, summary: SNAPSHOT });
      expect(takeSnapshot).toHaveBeenCalledWith(CONTEXT);
      expect(getSummaryContext).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(59_999);

      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);

      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(2);
    });
  });

  describe("minute snapshot handler", () => {
    it("receives every minute snapshot", async () => {
      const onMinuteSnapshot = vi.fn();
      const { monitor: current } = createMonitor({ onMinuteSnapshot });

      current.start();
      await vi.advanceTimersByTimeAsync(40_000);

      expect(onMinuteSnapshot).toHaveBeenCalledTimes(1);
      expect(onMinuteSnapshot).toHaveBeenCalledWith(SNAPSHOT);

      await vi.advanceTimersByTimeAsync(60_000);

      expect(onMinuteSnapshot).toHaveBeenCalledTimes(2);
    });

    it("ignores an exception from the handler: the summary is still logged, the gap check runs and the next pass fires", async () => {
      const { monitor: current, recordList } = createMonitor({
        onMinuteSnapshot: () => {
          throw new Error("handler failed");
        },
      });

      current.start();
      await vi.advanceTimersByTimeAsync(40_000);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(2);
      expect(recordList.filter((record) => record.msg === "minute summary failed")).toHaveLength(0);
    });
  });

  describe("minute summary timing", () => {
    it("writes the first summary at the nearest boundary when started in the middle of a minute", async () => {
      const { monitor: current, recordList } = createMonitor({});

      vi.setSystemTime(START_TIME + 39_500);
      current.start();
      await vi.advanceTimersByTimeAsync(499);

      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(1);

      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(60_000);

      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(2);
    });

    it("writes the next summary on the next minute boundary when a pass fired late", async () => {
      const { monitor: current, recordList } = createMonitor({});

      current.start();
      await vi.advanceTimersByTimeAsync(39_999);

      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(START_TIME + 40_700);

      await vi.advanceTimersByTimeAsync(1);
      nowSpy.mockRestore();

      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(59_299);

      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);

      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(2);
    });
  });

  describe("heartbeat", () => {
    it("writes the heartbeat file at once on start and then every 5 seconds", async () => {
      const { monitor: current } = createMonitor({});

      current.start();
      await waitForFileContent(heartbeatFilePath, String(START_TIME));
      await vi.advanceTimersByTimeAsync(4999);

      expect(await readFile(heartbeatFilePath, "utf8")).toBe(String(START_TIME));

      await vi.advanceTimersByTimeAsync(1);
      await waitForFileContent(heartbeatFilePath, String(START_TIME + 5000));
      await vi.advanceTimersByTimeAsync(5000);
      await waitForFileContent(heartbeatFilePath, String(START_TIME + 10_000));
    });

    it("logs a failed heartbeat write at error level and keeps running", async () => {
      const { monitor: current, recordList } = createMonitor({});

      await rm(directoryPath, { recursive: true, force: true });
      current.start();
      await vi.advanceTimersByTimeAsync(5000);
      await vi.waitFor(() => {
        expect(
          recordList.some((record) => record.level === ERROR_LEVEL && record.msg === "heartbeat write failed"),
        ).toBe(true);
      });
    });
  });

  describe("exchange silence", () => {
    it("raises an alert after more than 30 seconds without an Ok response", async () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.start();
      await vi.advanceTimersByTimeAsync(30_000);

      expect(sendAlert).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5000);

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "exchange-silent",
          text: "No successful exchange responses for 35 s",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    it("resets the countdown on an Ok response", async () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.start();
      await vi.advanceTimersByTimeAsync(25_000);
      current.handleRequestFinished(createRequestReport(ExchangeOutcomeEnum.Ok));
      await vi.advanceTimersByTimeAsync(30_000);

      expect(sendAlert).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5000);

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "exchange-silent",
          text: "No successful exchange responses for 35 s",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    it("is not reset by responses with other outcomes", async () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.start();
      await vi.advanceTimersByTimeAsync(25_000);
      current.handleRequestFinished(createRequestReport(ExchangeOutcomeEnum.RateLimited));
      current.handleRequestFinished(createRequestReport(ExchangeOutcomeEnum.Failed));
      current.handleRequestFinished(createRequestReport(ExchangeOutcomeEnum.Forbidden));
      await vi.advanceTimersByTimeAsync(10_000);

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "exchange-silent",
          text: "No successful exchange responses for 35 s",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });
  });

  describe("forwarding to the summary", () => {
    it("passes requests, sample outcomes and writes to the summary", () => {
      const { monitor: current, recordRequest, recordSampleOutcome, recordWrite } = createMonitor({});
      const report = createRequestReport(ExchangeOutcomeEnum.Ok);
      const outcome = {
        isNewValue: true,
        isValueChangedWithSameTime: false,
        changeList: [],
        filledMinuteCount: 0,
        pollGapMs: null,
        valueAgeMs: null,
        minuteLatenessMs: null,
        newMinuteValueAgeMs: null,
      };
      const writeResult = { upsertRowCount: 1, updateOnlyRowCount: 0, durationMs: 5 };

      current.handleRequestFinished(report);
      current.handleSampleOutcome(outcome);
      current.handleWriteSucceeded(writeResult);

      expect(recordRequest).toHaveBeenCalledWith(report);
      expect(recordSampleOutcome).toHaveBeenCalledWith(outcome);
      expect(recordWrite).toHaveBeenCalledWith(writeResult);
    });
  });

  describe("alerts", () => {
    it("announces the start", () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      current.announceStarted({
        usableAddressList: ["10.0.0.1", "10.0.0.2"],
        missingAddressList: [],
        symbolCount: 500,
        pollPlan: ROUND_POLL_PLAN,
      });

      expect(sendAlert).toHaveBeenCalledWith({
        key: "started",
        text: "Started: version 1.2.3, addresses 10.0.0.1, 10.0.0.2, symbols 500, poll mode round, budget 2100 requests per address per minute",
        minRepeatIntervalMs: 0,
      });
      expect(recordList.some((record) => record.level === INFO_LEVEL && record.msg === "started")).toBe(true);
    });

    it("lists missing addresses in the start announcement", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.announceStarted({
        usableAddressList: ["10.0.0.1"],
        missingAddressList: ["10.0.0.9", "10.0.0.8"],
        symbolCount: 7,
        pollPlan: ROUND_POLL_PLAN,
      });

      expect(sendAlert).toHaveBeenCalledWith({
        key: "started",
        text: "Started: version 1.2.3, addresses 10.0.0.1, symbols 7, poll mode round, budget 2100 requests per address per minute, missing addresses 10.0.0.9, 10.0.0.8",
        minRepeatIntervalMs: 0,
      });
    });

    it("shows the sweep schedule in the start announcement and in the start log record", () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      current.announceStarted({
        usableAddressList: ["10.0.0.1", "10.0.0.2"],
        missingAddressList: [],
        symbolCount: 500,
        pollPlan: SWEEP_POLL_PLAN,
      });

      expect(sendAlert).toHaveBeenCalledWith({
        key: "started",
        text: "Started: version 1.2.3, addresses 10.0.0.1, 10.0.0.2, symbols 500, poll mode sweep, address count 2, sweeps per address 2, dense window 1.6-10.0 s with 50% of sweeps, end guard 2.0 s, sweep moments 1.6A 10.0B 34.0A 58.0B",
        minRepeatIntervalMs: 0,
      });
      expect(recordList.find((record) => record.msg === "started")).toMatchObject({
        pollPlan: {
          pollMode: "sweep",
          sweepsPerAddress: 2,
          denseWindow: { startMs: 1600, endMs: 10_000, sharePercent: 50 },
          endGuardMs: 2000,
          sweepMomentList: ["1.6A", "10.0B", "34.0A", "58.0B"],
        },
      });
    });

    it("alerts about a paused address with the end of the pause", () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      current.handleAddressStateChanged(createAddressChange({ pausedUntil: 1_795_850_400_000 }));

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "address:10.0.0.2:rateLimited",
          text: "Address 10.0.0.2 paused: rateLimited until 2026-11-28 07:20:00 UTC",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
      expect(recordList.some((record) => record.level === WARN_LEVEL && record.msg === "address paused")).toBe(true);
    });

    it("alerts about a paused address with a detail and without an end", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleAddressStateChanged(
        createAddressChange({ reason: AddressPauseReasonEnum.FailureBackoff, detail: "3 failures in a row" }),
      );

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "address:10.0.0.2:failureBackoff",
          text: "Address 10.0.0.2 paused: failureBackoff. 3 failures in a row",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    it("alerts about a paused address with both the end and a detail", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleAddressStateChanged(
        createAddressChange({
          reason: AddressPauseReasonEnum.Forbidden,
          pausedUntil: 1_795_850_400_000,
          detail: "HTTP 403",
        }),
      );

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "address:10.0.0.2:forbidden",
          text: "Address 10.0.0.2 paused: forbidden until 2026-11-28 07:20:00 UTC. HTTP 403",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    it("alerts that a banned address is disabled until restart", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleAddressStateChanged(createAddressChange({ reason: AddressPauseReasonEnum.Banned }));
      current.handleAddressStateChanged(
        createAddressChange({ reason: AddressPauseReasonEnum.Banned, detail: "HTTP 418" }),
      );

      expect(sendAlert).toHaveBeenNthCalledWith(
        1,
        {
          key: "address:10.0.0.2:banned:disabled",
          text: "Address 10.0.0.2 is banned by the exchange and disabled until restart",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
      expect(sendAlert).toHaveBeenNthCalledWith(
        2,
        {
          key: "address:10.0.0.2:banned:disabled",
          text: `Address 10.0.0.2 is banned by the exchange and disabled until restart. HTTP 418 (ongoing since ${formatUtcTimestamp(START_TIME)})`,
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    it("alerts about a ban with an end as a plain pause", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleAddressStateChanged(
        createAddressChange({ reason: AddressPauseReasonEnum.Banned, pausedUntil: 1_795_850_400_000 }),
      );

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "address:10.0.0.2:banned",
          text: "Address 10.0.0.2 paused: banned until 2026-11-28 07:20:00 UTC",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    it("alerts about an address missing on the interfaces", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleAddressStateChanged(createAddressChange({ reason: AddressPauseReasonEnum.MissingOnInterface }));

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "address:10.0.0.2:missingOnInterface",
          text: "Address 10.0.0.2 is not present on the network interfaces and is skipped",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    describe("alert keys of address changes through the real alert sender", () => {
      function createMonitorWithRealSender() {
        const memoryLogger = createMemoryLogger();
        const scripted = createScriptedTransport();
        const sender = createAlertSender({
          logger: memoryLogger.logger,
          transport: scripted.transport,
        });
        const { monitor: current } = createMonitor({ alertSender: sender });

        return { current, sender, ...scripted };
      }

      it("sends the disabled alert of an address even when its blocks were just thinned out", async () => {
        const { current, sender, sendText } = createMonitorWithRealSender();

        for (const offsetMs of [0, 60_000]) {
          await advanceTo({ targetMs: START_TIME + offsetMs, sender });
          current.handleAddressStateChanged(
            createAddressChange({
              reason: AddressPauseReasonEnum.Banned,
              pausedUntil: START_TIME + offsetMs + 600_000,
            }),
          );
          await sender.drain();
        }

        await advanceTo({ targetMs: START_TIME + 180_000, sender });
        current.handleAddressStateChanged(createAddressChange({ reason: AddressPauseReasonEnum.Banned }));
        await sender.drain();

        expect(sendText).toHaveBeenCalledTimes(3);
        expect(sendText.mock.calls[2]?.[0]).toContain("disabled until restart");
      });

      it("thins out rate limit alerts that arrive every minute with a different end for an hour", async () => {
        const { current, sender, attemptList } = createMonitorWithRealSender();

        for (let minute = 0; minute <= 60; minute += 1) {
          await advanceTo({ targetMs: START_TIME + minute * 60_000, sender });
          current.handleAddressStateChanged(
            createAddressChange({
              reason: AddressPauseReasonEnum.RateLimited,
              pausedUntil: START_TIME + minute * 60_000 + 30_000,
            }),
          );
          await sender.drain();
        }

        expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([0, 60_000, 300_000, 1_260_000]);
      });

      it("sends at once a new block that comes after a quiet gap longer than two minutes", async () => {
        const { current, sender, attemptList } = createMonitorWithRealSender();

        for (const offsetMs of [0, 60_000, 210_000]) {
          await advanceTo({ targetMs: START_TIME + offsetMs, sender });
          current.handleAddressStateChanged(
            createAddressChange({
              reason: AddressPauseReasonEnum.Forbidden,
              pausedUntil: START_TIME + offsetMs + 30_000,
            }),
          );
          await sender.drain();
        }

        expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([0, 60_000, 210_000]);
      });

      it("uses one alert key for 1000 pauses of one address with different ends", () => {
        const { monitor: current, sendAlert } = createMonitor({});

        for (let pauseIndex = 0; pauseIndex < 1000; pauseIndex += 1) {
          current.handleAddressStateChanged(
            createAddressChange({
              reason: AddressPauseReasonEnum.Banned,
              pausedUntil: START_TIME + pauseIndex * 60_000,
            }),
          );
        }

        expect(new Set(sendAlert.mock.calls.map(([alert]) => alert.key))).toEqual(new Set(["address:10.0.0.2:banned"]));
      });

      it("thins out the alerts of weight threshold pauses that arrive every minute", async () => {
        const { current, sender, attemptList } = createMonitorWithRealSender();

        for (let minute = 0; minute <= 22; minute += 1) {
          await advanceTo({ targetMs: START_TIME + minute * 60_000, sender });
          current.handleAddressStateChanged(
            createAddressChange({
              reason: AddressPauseReasonEnum.WeightThreshold,
              pausedUntil: START_TIME + minute * 60_000 + 30_000,
            }),
          );
          await sender.drain();
        }

        expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([0, 60_000, 300_000, 1_260_000]);
      });
    });

    it("does not alert when a pause is lifted and only logs it at info level", () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      current.handleAddressStateChanged(createAddressChange({ isResumed: true }));

      expect(sendAlert).not.toHaveBeenCalled();
      expect(recordList.some((record) => record.level === INFO_LEVEL && record.msg === "address resumed")).toBe(true);
    });

    it("alerts about a failed write, counts it and logs it at error level", () => {
      const { monitor: current, sendAlert, recordWriteFailure, recordList } = createMonitor({});

      current.handleWriteFailed(new Error("connection refused"));

      expect(recordWriteFailure).toHaveBeenCalledTimes(1);
      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "database-write-failed",
          text: "Database write failed: connection refused",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
      expect(recordList.some((record) => record.level === ERROR_LEVEL && record.msg === "database write failed")).toBe(
        true,
      );
    });

    it("does not leak the connection string in the alert or in the log", () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      current.handleWriteFailed(new Error("connect failed for postgres://user:secret@127.0.0.1:5432/db and more"));

      const alertText = JSON.stringify(sendAlert.mock.calls);

      expect(alertText).toContain("postgres://***");
      expect(alertText).not.toContain("secret");
      expect(JSON.stringify(recordList)).not.toContain("secret");
    });

    it("masks an upper case connection string scheme", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleWriteFailed(new Error("connect failed for Postgres://user:secret@127.0.0.1:5432/db"));

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "database-write-failed",
          text: "Database write failed: connect failed for postgres://***",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    it("masks a connection string that crosses the cut-off border before cutting", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleWriteFailed(new Error(`${"x".repeat(190)} postgres://user:secret@127.0.0.1:5432/db and more`));

      const alertText = JSON.stringify(sendAlert.mock.calls);

      expect(alertText).not.toContain("secret");
      expect(alertText).not.toContain("127.0.0.1");
      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "database-write-failed",
          text: `Database write failed: ${"x".repeat(190)} postgres:`,
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    it("cuts the error text to 200 characters", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleWriteFailed(new Error("x".repeat(500)));

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "database-write-failed",
          text: `Database write failed: ${"x".repeat(200)}`,
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    it("uses String() for an error that is not an Error", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleWriteFailed("plain text");

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "database-write-failed",
          text: "Database write failed: plain text",
          minRepeatIntervalMs: 60_000,
        },
        expect.any(Function),
      );
    });

    it("alerts about a buffer overflow", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleBufferOverflow(1234);

      expect(sendAlert).toHaveBeenCalledWith({
        key: "buffer-overflow",
        text: "Dropped 1234 pending kline rows: the database has been unavailable for too long",
        minRepeatIntervalMs: 60_000,
      });
    });
  });

  describe("disk space", () => {
    it("alerts when the free space is 19.9 percent", async () => {
      const { monitor: current, sendAlert } = createMonitor({ readDiskFreePercent: () => Promise.resolve(19.9) });

      current.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "disk-space",
          text: "Disk free space is 19.9% (limit 20%)",
          minRepeatIntervalMs: 3_600_000,
        },
        expect.any(Function),
      );
    });

    it("rounds the percent in the text down to one decimal", async () => {
      const { monitor: current, sendAlert } = createMonitor({ readDiskFreePercent: () => Promise.resolve(19.96) });

      current.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "disk-space",
          text: "Disk free space is 19.9% (limit 20%)",
          minRepeatIntervalMs: 3_600_000,
        },
        expect.any(Function),
      );
    });

    it("does not alert when stop was called before a pending read finished", async () => {
      let finishRead: (freePercent: number) => void = () => undefined;
      const pendingRead = new Promise<number>((resolve) => {
        finishRead = resolve;
      });
      const {
        monitor: current,
        sendAlert,
        readDiskFreePercent,
      } = createMonitor({ readDiskFreePercent: () => pendingRead });

      current.start();
      await vi.advanceTimersByTimeAsync(0);
      current.stop();
      finishRead(5);
      await vi.advanceTimersByTimeAsync(0);

      expect(readDiskFreePercent).toHaveBeenCalledTimes(1);
      expect(sendAlert).not.toHaveBeenCalled();
    });

    it("does not alert when the free space is exactly 20 percent", async () => {
      const {
        monitor: current,
        sendAlert,
        readDiskFreePercent,
      } = createMonitor({ readDiskFreePercent: () => Promise.resolve(20) });

      current.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(readDiskFreePercent).toHaveBeenCalledTimes(1);
      expect(sendAlert).not.toHaveBeenCalled();
    });

    it("checks again every 5 minutes", async () => {
      const { monitor: current, readDiskFreePercent } = createMonitor({});

      current.start();
      await vi.advanceTimersByTimeAsync(299_999);

      expect(readDiskFreePercent).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);

      expect(readDiskFreePercent).toHaveBeenCalledTimes(2);
    });

    it("logs a failed read at error level and keeps checking", async () => {
      const readDiskFreePercent = vi
        .fn<DiskFreePercentReader>()
        .mockRejectedValueOnce(new Error("statfs failed"))
        .mockResolvedValue(10);
      const { monitor: current, sendAlert, recordList } = createMonitor({ readDiskFreePercent });

      current.start();
      await vi.advanceTimersByTimeAsync(0);

      expect(sendAlert).not.toHaveBeenCalled();
      expect(
        recordList.some((record) => record.level === ERROR_LEVEL && record.msg === "disk space check failed"),
      ).toBe(true);

      await vi.advanceTimersByTimeAsync(300_000);

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "disk-space",
          text: "Disk free space is 10.0% (limit 20%)",
          minRepeatIntervalMs: 3_600_000,
        },
        expect.any(Function),
      );
    });
  });

  describe("clock drift", () => {
    it("does not alert at 250 ms", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleClockDrift({ driftMs: 250, uncertaintyMs: 0 });
      current.handleClockDrift({ driftMs: -250, uncertaintyMs: 0 });

      expect(sendAlert).not.toHaveBeenCalled();
    });

    it("alerts at 251 ms and at -251 ms", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleClockDrift({ driftMs: 251, uncertaintyMs: 0 });
      current.handleClockDrift({ driftMs: -251, uncertaintyMs: 0 });

      const expected = {
        key: "clock-drift",
        text: "Server clock differs from the exchange by 251 ms (limit 250 ms, measurement error up to 0 ms)",
        minRepeatIntervalMs: 3_600_000,
      };

      expect(sendAlert).toHaveBeenNthCalledWith(1, expected, expect.any(Function));
      expect(sendAlert).toHaveBeenNthCalledWith(
        2,
        { ...expected, text: `${expected.text} (ongoing since ${formatUtcTimestamp(START_TIME)})` },
        expect.any(Function),
      );
    });
  });

  describe("sweep polling", () => {
    it("passes the sweep result to the summary", () => {
      const { monitor: current, recordSweepResult } = createMonitor({});

      current.handleSweepResult(SweepResultEnum.SkippedByPause);

      expect(recordSweepResult).toHaveBeenCalledWith(SweepResultEnum.SkippedByPause);
    });

    it("passes the carried over count and the sweep duration to the summary", () => {
      const { monitor: current, recordSweepCarriedOver, recordSweepDuration } = createMonitor({});

      current.handleSweepCarriedOver(7);
      current.handleSweepDuration(2500);

      expect(recordSweepCarriedOver).toHaveBeenCalledWith(7);
      expect(recordSweepDuration).toHaveBeenCalledWith(2500);
    });

    it("raises one problem when the schedule is unavailable and clears it when it is back", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleSweepScheduleUnavailable("600 symbols do not fit into the budget");

      expect(sendAlert).toHaveBeenCalledTimes(1);
      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "sweep-schedule-unavailable",
          text: "Sweep polling is unavailable, falling back to round polling: 600 symbols do not fit into the budget",
          minRepeatIntervalMs: 3_600_000,
        },
        expect.any(Function),
      );
      expect(current.getActiveProblemList().map((problem) => problem.key)).toEqual(["sweep-schedule-unavailable"]);

      current.handleSweepScheduleRestored();

      expect(current.getActiveProblemList()).toEqual([]);
    });
  });

  describe("stop", () => {
    it("removes every timer", async () => {
      const { monitor: current, sendAlert, recordList, readDiskFreePercent, getSummaryContext } = createMonitor({});

      current.start();
      await vi.advanceTimersByTimeAsync(0);
      current.stop();

      const recordCount = recordList.length;

      await vi.advanceTimersByTimeAsync(1_000_000);

      expect(recordList).toHaveLength(recordCount);
      expect(sendAlert).not.toHaveBeenCalled();
      expect(readDiskFreePercent).toHaveBeenCalledTimes(1);
      expect(getSummaryContext).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("observation gap", () => {
    function createSnapshotWithGap(pollGapP99Ms: number | null): MinuteSummarySnapshot {
      return { ...SNAPSHOT, sample: { ...SNAPSHOT.sample, pollGapP99Ms } };
    }

    function listGapAlertList(sendAlert: Mock<AlertSender["sendAlert"]>) {
      return sendAlert.mock.calls.filter((call) => call[0].key === "observation-gap");
    }

    it("alerts when the 99th percentile of the polling gap is above the limit", async () => {
      const { monitor: current, sendAlert, takeSnapshot } = createMonitor({});

      takeSnapshot.mockReturnValue(createSnapshotWithGap(31_000));
      current.start();
      await vi.advanceTimersByTimeAsync(40_000);

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "observation-gap",
          text: "Polling gap (99th percentile 31 s) exceeds the observation limit 30 s: kline rows are not created for affected symbols",
          minRepeatIntervalMs: 600_000,
        },
        expect.any(Function),
      );
    });

    it("does not alert when the 99th percentile equals the limit", async () => {
      const { monitor: current, sendAlert, takeSnapshot } = createMonitor({});

      takeSnapshot.mockReturnValue(createSnapshotWithGap(30_000));
      current.start();
      await vi.advanceTimersByTimeAsync(40_000);

      expect(listGapAlertList(sendAlert)).toHaveLength(0);
    });

    it("does not alert when the 99th percentile is null", async () => {
      const { monitor: current, sendAlert, takeSnapshot } = createMonitor({});

      takeSnapshot.mockReturnValue(createSnapshotWithGap(null));
      current.start();
      await vi.advanceTimersByTimeAsync(40_000);

      expect(listGapAlertList(sendAlert)).toHaveLength(0);
    });

    it("uses the limit given at creation", async () => {
      const { monitor: current, sendAlert, takeSnapshot } = createMonitor({ observationGapLimitMs: 120_000 });

      takeSnapshot.mockReturnValue(createSnapshotWithGap(121_000));
      current.start();
      await vi.advanceTimersByTimeAsync(40_000);

      expect(listGapAlertList(sendAlert)).toHaveLength(1);
      expect(listGapAlertList(sendAlert)[0]).toEqual([
        {
          key: "observation-gap",
          text: "Polling gap (99th percentile 121 s) exceeds the observation limit 120 s: kline rows are not created for affected symbols",
          minRepeatIntervalMs: 600_000,
        },
        expect.any(Function),
      ]);
    });

    it("does not alert when the gap is above the default limit but below the limit given at creation", async () => {
      const { monitor: current, sendAlert, takeSnapshot } = createMonitor({ observationGapLimitMs: 120_000 });

      takeSnapshot.mockReturnValue(createSnapshotWithGap(100_000));
      current.start();
      await vi.advanceTimersByTimeAsync(40_000);

      expect(listGapAlertList(sendAlert)).toHaveLength(0);
    });

    it("alerts on every minute summary while the gap stays above the limit", async () => {
      const { monitor: current, sendAlert, takeSnapshot } = createMonitor({});

      takeSnapshot.mockReturnValue(createSnapshotWithGap(31_000));
      current.start();
      await vi.advanceTimersByTimeAsync(40_000 + 60_000);

      expect(listGapAlertList(sendAlert)).toHaveLength(2);
    });
  });

  describe("startup, pause storage and fatal error handlers", () => {
    const CONNECTION_ERROR = new Error("cannot connect to postgres://user:secret@10.0.0.1:5432/db right now");

    it("reports a database that is not ready at start with a warning and a slow repeat", () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      current.handleDatabaseNotReady(new Error("connection refused"));

      expect(sendAlert).toHaveBeenCalledWith(
        {
          key: "database-not-ready",
          text: "Database is not ready at start: connection refused. Waiting",
          minRepeatIntervalMs: 3_600_000,
        },
        expect.any(Function),
      );
      expect(
        recordList.some((record) => record.level === WARN_LEVEL && record.msg === "database not ready at start"),
      ).toBe(true);
    });

    it("reports a failed pause save per address with an error and a slow repeat", () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      current.handlePauseSaveFailed("10.0.0.2", new Error("disk full"));
      current.handlePauseSaveFailed("10.0.0.3", new Error("disk full"));

      expect(sendAlert).toHaveBeenNthCalledWith(
        1,
        {
          key: "pause-save-failed:10.0.0.2",
          text: "Could not store the pause of address 10.0.0.2: disk full. A restart may send requests to a blocked address",
          minRepeatIntervalMs: 3_600_000,
        },
        expect.any(Function),
      );
      expect(sendAlert).toHaveBeenNthCalledWith(
        2,
        {
          key: "pause-save-failed:10.0.0.3",
          text: "Could not store the pause of address 10.0.0.3: disk full. A restart may send requests to a blocked address",
          minRepeatIntervalMs: 3_600_000,
        },
        expect.any(Function),
      );
      expect(
        recordList.some(
          (record) =>
            record.level === ERROR_LEVEL &&
            record.msg === "address pause save failed" &&
            record.sourceAddress === "10.0.0.2",
        ),
      ).toBe(true);
    });

    it("writes the not ready record at warn level once a minute and at debug level otherwise, but alerts on every call", async () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      for (let step = 0; step < 36; step += 1) {
        current.handleDatabaseNotReady(new Error("connection refused"));
        await vi.advanceTimersByTimeAsync(5000);
      }

      const noteList = recordList.filter((record) => record.msg === "database not ready at start");
      const warnList = noteList.filter((record) => record.level === WARN_LEVEL);

      expect(noteList).toHaveLength(36);
      expect(warnList.map((record) => Number(record.time) - START_TIME)).toEqual([0, 60_000, 120_000]);
      expect(noteList.filter((record) => record.level === DEBUG_LEVEL)).toHaveLength(33);
      expect(sendAlert).toHaveBeenCalledTimes(36);
    });

    it("writes the pause save failure record at error level once a minute per address and at debug level otherwise", async () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      for (let step = 0; step < 13; step += 1) {
        current.handlePauseSaveFailed("10.0.0.2", new Error("disk full"));

        if (step >= 2) {
          current.handlePauseSaveFailed("10.0.0.3", new Error("disk full"));
        }

        await vi.advanceTimersByTimeAsync(15_000);
      }

      const noteList = recordList.filter((record) => record.msg === "address pause save failed");
      const errorOffsetList = (sourceAddress: string) =>
        noteList
          .filter((record) => record.level === ERROR_LEVEL && record.sourceAddress === sourceAddress)
          .map((record) => Number(record.time) - START_TIME);

      expect(errorOffsetList("10.0.0.2")).toEqual([0, 60_000, 120_000, 180_000]);
      expect(errorOffsetList("10.0.0.3")).toEqual([30_000, 90_000, 150_000]);
      expect(noteList.filter((record) => record.level === DEBUG_LEVEL)).toHaveLength(13 + 11 - 7);
      expect(sendAlert).toHaveBeenCalledTimes(13 + 11);
    });

    it("reports a fatal error at fatal level and always sends the alert", () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      current.handleFatalError(new Error("out of memory"));

      expect(sendAlert).toHaveBeenCalledWith({
        key: "fatal-error",
        text: "Fatal error: out of memory",
        minRepeatIntervalMs: 0,
      });
      expect(recordList.some((record) => record.level === FATAL_LEVEL && record.msg === "fatal error")).toBe(true);
    });

    it("masks a connection string in the error text of every handler, in the alert and in the log", () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      current.handleDatabaseNotReady(CONNECTION_ERROR);
      current.handlePauseSaveFailed("10.0.0.2", CONNECTION_ERROR);
      current.handleFatalError(CONNECTION_ERROR);

      const serialized = JSON.stringify([sendAlert.mock.calls, recordList]);

      expect(sendAlert).toHaveBeenCalledTimes(3);
      expect(serialized).toContain("postgres://***");
      expect(serialized).not.toContain("secret");
      expect(serialized).not.toContain("10.0.0.1:5432");
    });

    it("uses the text of a value that is not an Error", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      current.handleFatalError("plain failure");

      expect(sendAlert).toHaveBeenCalledWith({
        key: "fatal-error",
        text: "Fatal error: plain failure",
        minRepeatIntervalMs: 0,
      });
    });

    it("works before start and after stop without throwing", () => {
      const { monitor: current, sendAlert } = createMonitor({});

      expect(() => {
        current.handleDatabaseNotReady(new Error("a"));
        current.handlePauseSaveFailed("10.0.0.2", new Error("b"));
        current.handleFatalError(new Error("c"));
      }).not.toThrow();

      current.start();
      current.stop();

      expect(() => {
        current.handleDatabaseNotReady(new Error("d"));
        current.handlePauseSaveFailed("10.0.0.2", new Error("e"));
        current.handleFatalError(new Error("f"));
      }).not.toThrow();
      expect(sendAlert).toHaveBeenCalledTimes(6);
    });
  });

  describe("failures inside timer passes", () => {
    it("keeps the summary running after an exception", async () => {
      const getSummaryContext = vi
        .fn<SummaryContextProvider>()
        .mockImplementationOnce(() => {
          throw new Error("context failed");
        })
        .mockReturnValue(CONTEXT);
      const { monitor: current, recordList } = createMonitor({ getSummaryContext });

      current.start();
      await vi.advanceTimersByTimeAsync(40_000);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(recordList.some((record) => record.level === ERROR_LEVEL && record.msg === "minute summary failed")).toBe(
        true,
      );
      expect(recordList.filter((record) => record.msg === "minute summary")).toHaveLength(1);
    });

    it("keeps the heartbeat running after an exception in the silence check", async () => {
      const { monitor: current, sendAlert, recordList } = createMonitor({});

      sendAlert.mockImplementationOnce(() => {
        throw new Error("alert failed");
      });
      current.start();
      await waitForFileContent(heartbeatFilePath, String(START_TIME));

      for (let step = 1; step <= 8; step += 1) {
        await vi.advanceTimersByTimeAsync(5000);
        await waitForFileContent(heartbeatFilePath, String(START_TIME + step * 5000));
      }

      expect(
        recordList.some((record) => record.level === ERROR_LEVEL && record.msg === "exchange silence check failed"),
      ).toBe(true);
      expect(sendAlert).toHaveBeenCalledTimes(2);
    });
  });
});
