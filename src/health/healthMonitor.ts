import { AddressPauseReasonEnum, ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type {
  AddressStateChange,
  Alert,
  KlineWriteResult,
  RequestReport,
  SampleOutcome,
  SweepResultEnum,
} from "../shared/oiParser.types.js";
import { formatUtcTimestamp, getMinuteStart, MINUTE_MS } from "../shared/time.js";
import { formatPollPlanText } from "../polling/pollPlan.js";
import type { DataLagVerdict } from "./dataLagMonitor.types.js";
import { formatDuration } from "./durationText.js";
import { writeHeartbeat } from "./heartbeat.js";
import type {
  ActiveProblem,
  ClockDriftMeasurement,
  CreateHealthMonitorArgs,
  HealthMonitor,
  ProblemEvent,
  StartAnnouncement,
} from "./healthMonitor.types.js";
import type { MinuteSummarySnapshot } from "./minuteSummary.types.js";
import { createProblemTracker } from "./problemTracker.js";
import type { ProblemSpec } from "./problemTracker.types.js";

const ALERT_REPEAT_MS = 60_000;
const SLOW_ALERT_REPEAT_MS = 3_600_000;
const OBSERVATION_ALERT_REPEAT_MS = 600_000;
const DATABASE_NOT_READY_LOG_INTERVAL_MS = 60_000;
const PAUSE_SAVE_FAILED_LOG_INTERVAL_MS = 60_000;
const EXCHANGE_SILENCE_LIMIT_MS = 30_000;
const DISK_FREE_LIMIT_PERCENT = 20;
const CLOCK_DRIFT_LIMIT_MS = 250;
const HEARTBEAT_INTERVAL_MS = 5000;
const DISK_CHECK_INTERVAL_MS = 300_000;
const MAX_ERROR_TEXT_LENGTH = 200;
const EARLY_FIRE_TOLERANCE_MS = 1000;
const EXCHANGE_SILENCE_CONFIRM_MS = 60_000;
const WRITE_FAILURE_CONFIRM_MS = 60_000;
const DATA_LAG_CONFIRM_MS = 120_000;
const OBSERVATION_NORMAL_SUMMARY_COUNT = 5;
const DISK_CONFIRM_MS = 600_000;
const CLOCK_DRIFT_CONFIRM_MS = 600_000;
const CONNECTION_STRING_PATTERN = /postgres(ql)?:\/\/\S+/gi;

function toSafeErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);

  return text.replace(CONNECTION_STRING_PATTERN, "postgres://***").slice(0, MAX_ERROR_TEXT_LENGTH);
}

function buildStartedText(appVersion: string, announcement: StartAnnouncement): string {
  const baseText = `Started: version ${appVersion}, addresses ${announcement.usableAddressList.join(", ")}, symbols ${String(announcement.symbolCount)}, ${formatPollPlanText(announcement.pollPlan)}`;

  if (announcement.missingAddressList.length === 0) {
    return baseText;
  }

  return `${baseText}, missing addresses ${announcement.missingAddressList.join(", ")}`;
}

function buildAddressAlertText(change: AddressStateChange): string {
  const detailText = change.detail !== null && change.detail.length > 0 ? `. ${change.detail}` : "";

  if (change.reason === AddressPauseReasonEnum.MissingOnInterface) {
    return `Address ${change.sourceAddress} is not present on the network interfaces and is skipped`;
  }

  if (change.reason === AddressPauseReasonEnum.Banned && change.pausedUntil === null) {
    return `Address ${change.sourceAddress} is banned by the exchange and disabled until restart${detailText}`;
  }

  const untilText = change.pausedUntil === null ? "" : ` until ${formatUtcTimestamp(change.pausedUntil)}`;

  return `Address ${change.sourceAddress} paused: ${change.reason}${untilText}${detailText}`;
}

function buildAddressAlertKey(change: AddressStateChange): string {
  const baseKey = `address:${change.sourceAddress}:${change.reason}`;

  if (change.reason === AddressPauseReasonEnum.Banned && change.pausedUntil === null) {
    return `${baseKey}:disabled`;
  }

  return baseKey;
}

function buildDataLagText(verdict: DataLagVerdict): string {
  const baseText = `Data lag: median ${formatDuration(verdict.medianLagMs)}, ${String(verdict.laggardCount)} coins behind more than 5 min`;

  if (verdict.worstList.length === 0) {
    return baseText;
  }

  const worstText = verdict.worstList.map((entry) => `${entry.symbol} ${formatDuration(entry.lagMs)}`).join(", ");

  return `${baseText} (worst: ${worstText})`;
}

function createHealthMonitor(args: CreateHealthMonitorArgs): HealthMonitor {
  const {
    summary,
    alertSender,
    logger,
    appVersion,
    heartbeatFilePath,
    getSummaryContext,
    readDiskFreePercent,
    observationGapLimitMs,
    onMinuteSnapshot,
  } = args;
  let isRunning = false;
  let lastOkResponseAt = 0;
  let summaryTimer: NodeJS.Timeout | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let diskTimer: NodeJS.Timeout | null = null;
  let lastDatabaseNotReadyLogAt: number | null = null;
  let normalSummaryCount = 0;
  const lastPauseSaveFailedLogAtByAddress = new Map<string, number>();
  const problemTracker = createProblemTracker({ alertSender });

  function raiseAlert(key: string, text: string, minRepeatIntervalMs: number): void {
    alertSender.sendAlert({ key, text, minRepeatIntervalMs });
  }

  function raiseProblem(spec: ProblemSpec, alert: Alert): void {
    problemTracker.raise({ ...spec, text: alert.text, alert });
  }

  function checkExchangeSilence(): void {
    const silenceMs = Date.now() - lastOkResponseAt;

    if (silenceMs > EXCHANGE_SILENCE_LIMIT_MS) {
      raiseProblem(
        { key: "exchange-silent", title: "Exchange silent", confirmMs: EXCHANGE_SILENCE_CONFIRM_MS },
        {
          key: "exchange-silent",
          text: `No successful exchange responses for ${String(Math.floor(silenceMs / 1000))} s`,
          minRepeatIntervalMs: ALERT_REPEAT_MS,
        },
      );
    }
  }

  function checkObservationGap(pollGapP99Ms: number | null): void {
    if (pollGapP99Ms === null) {
      return;
    }

    if (pollGapP99Ms <= observationGapLimitMs) {
      normalSummaryCount += 1;

      if (normalSummaryCount >= OBSERVATION_NORMAL_SUMMARY_COUNT) {
        problemTracker.clear("observation-gap");
      }

      return;
    }

    normalSummaryCount = 0;
    raiseProblem(
      { key: "observation-gap", title: "Polling gap", confirmMs: 0 },
      {
        key: "observation-gap",
        text: `Polling gap (99th percentile ${String(Math.floor(pollGapP99Ms / 1000))} s) exceeds the observation limit ${String(Math.floor(observationGapLimitMs / 1000))} s: kline rows are not created for affected symbols`,
        minRepeatIntervalMs: OBSERVATION_ALERT_REPEAT_MS,
      },
    );
  }

  function notifySnapshotHandler(snapshot: MinuteSummarySnapshot): void {
    try {
      onMinuteSnapshot?.(snapshot);
    } catch {
      return;
    }
  }

  function runSummaryPass(): void {
    const now = Date.now();

    summaryTimer = setTimeout(runSummaryPass, getMinuteStart(now + EARLY_FIRE_TOLERANCE_MS) + MINUTE_MS - now);

    try {
      const snapshot = summary.takeSnapshot(getSummaryContext());

      notifySnapshotHandler(snapshot);
      logger.info({ summary: snapshot }, "minute summary");
      checkObservationGap(snapshot.sample.pollGapP99Ms);
    } catch (error) {
      logger.error({ errorText: toSafeErrorText(error) }, "minute summary failed");
    }
  }

  function runHeartbeatWrite(): void {
    writeHeartbeat(heartbeatFilePath).catch((error: unknown) => {
      logger.error({ errorText: toSafeErrorText(error) }, "heartbeat write failed");
    });
  }

  function runHeartbeatPass(): void {
    heartbeatTimer = setTimeout(runHeartbeatPass, HEARTBEAT_INTERVAL_MS);

    try {
      checkExchangeSilence();
    } catch (error) {
      logger.error({ errorText: toSafeErrorText(error) }, "exchange silence check failed");
    }

    runHeartbeatWrite();
  }

  function runDiskPass(): void {
    diskTimer = setTimeout(runDiskPass, DISK_CHECK_INTERVAL_MS);

    try {
      readDiskFreePercent()
        .then((freePercent) => {
          if (!isRunning) {
            return;
          }

          if (freePercent < DISK_FREE_LIMIT_PERCENT) {
            raiseProblem(
              { key: "disk-space", title: "Low disk space", confirmMs: DISK_CONFIRM_MS },
              {
                key: "disk-space",
                text: `Disk free space is ${(Math.floor(freePercent * 10) / 10).toFixed(1)}% (limit ${String(DISK_FREE_LIMIT_PERCENT)}%)`,
                minRepeatIntervalMs: SLOW_ALERT_REPEAT_MS,
              },
            );
          } else {
            problemTracker.clear("disk-space");
          }
        })
        .catch((error: unknown) => {
          logger.error({ errorText: toSafeErrorText(error) }, "disk space check failed");
        });
    } catch (error) {
      logger.error({ errorText: toSafeErrorText(error) }, "disk space check failed");
    }
  }

  function start(): void {
    if (isRunning) {
      return;
    }

    isRunning = true;
    lastOkResponseAt = Date.now();
    summaryTimer = setTimeout(runSummaryPass, getMinuteStart(Date.now()) + MINUTE_MS - Date.now());
    heartbeatTimer = setTimeout(runHeartbeatPass, HEARTBEAT_INTERVAL_MS);
    runHeartbeatWrite();
    runDiskPass();
  }

  function stop(): void {
    isRunning = false;

    if (summaryTimer !== null) {
      clearTimeout(summaryTimer);
      summaryTimer = null;
    }

    if (heartbeatTimer !== null) {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }

    if (diskTimer !== null) {
      clearTimeout(diskTimer);
      diskTimer = null;
    }
  }

  function handleRequestFinished(report: RequestReport): void {
    summary.recordRequest(report);

    if (report.outcome === ExchangeOutcomeEnum.Ok) {
      lastOkResponseAt = Date.now();
      problemTracker.clear("exchange-silent");
    }
  }

  function handleSampleOutcome(outcome: SampleOutcome): void {
    summary.recordSampleOutcome(outcome);
  }

  function handleWriteSucceeded(result: KlineWriteResult): void {
    summary.recordWrite(result);
    problemTracker.clear("database-write-failed");
  }

  function handleWriteFailed(error: unknown): void {
    const errorText = toSafeErrorText(error);

    summary.recordWriteFailure();
    logger.error({ errorText }, "database write failed");
    raiseProblem(
      { key: "database-write-failed", title: "Database writes failing", confirmMs: WRITE_FAILURE_CONFIRM_MS },
      {
        key: "database-write-failed",
        text: `Database write failed: ${errorText}`,
        minRepeatIntervalMs: ALERT_REPEAT_MS,
      },
    );
  }

  function handleSweepResult(result: SweepResultEnum): void {
    summary.recordSweepResult(result);
  }

  function handleSweepCarriedOver(count: number): void {
    summary.recordSweepCarriedOver(count);
  }

  function handleSweepDuration(durationMs: number): void {
    summary.recordSweepDuration(durationMs);
  }

  function handleSweepScheduleUnavailable(detail: string): void {
    logger.warn({ detail }, "sweep schedule unavailable, round polling is used");
    raiseProblem(
      { key: "sweep-schedule-unavailable", title: "Sweep schedule unavailable", confirmMs: 0 },
      {
        key: "sweep-schedule-unavailable",
        text: `Sweep polling is unavailable, falling back to round polling: ${detail}`,
        minRepeatIntervalMs: SLOW_ALERT_REPEAT_MS,
      },
    );
  }

  function handleSweepScheduleRestored(): void {
    logger.info("sweep schedule available again, sweep polling resumed");
    problemTracker.clear("sweep-schedule-unavailable");
  }

  function handleAddressStateChanged(change: AddressStateChange): void {
    if (change.isResumed) {
      logger.info({ change }, "address resumed");
      problemTracker.clear(`address:${change.sourceAddress}`);

      return;
    }

    logger.warn({ change }, "address paused");

    const alert: Alert = {
      key: buildAddressAlertKey(change),
      text: buildAddressAlertText(change),
      minRepeatIntervalMs: ALERT_REPEAT_MS,
    };

    if (change.reason === AddressPauseReasonEnum.WeightThreshold) {
      alertSender.sendAlert(alert);

      return;
    }

    raiseProblem(
      { key: `address:${change.sourceAddress}`, title: `Address ${change.sourceAddress} paused`, confirmMs: 0 },
      alert,
    );
  }

  function handleClockDrift(measurement: ClockDriftMeasurement): void {
    const { driftMs, uncertaintyMs } = measurement;
    const absoluteDriftMs = Math.round(Math.abs(driftMs));

    if (absoluteDriftMs <= CLOCK_DRIFT_LIMIT_MS) {
      problemTracker.clear("clock-drift");

      return;
    }

    if (absoluteDriftMs - uncertaintyMs <= CLOCK_DRIFT_LIMIT_MS) {
      logger.info({ driftMs, uncertaintyMs }, "clock drift measurement skipped, the time request was too slow");

      return;
    }

    raiseProblem(
      { key: "clock-drift", title: "Clock drift", confirmMs: CLOCK_DRIFT_CONFIRM_MS },
      {
        key: "clock-drift",
        text: `Server clock differs from the exchange by ${String(absoluteDriftMs)} ms (limit ${String(CLOCK_DRIFT_LIMIT_MS)} ms, measurement error up to ${String(uncertaintyMs)} ms)`,
        minRepeatIntervalMs: SLOW_ALERT_REPEAT_MS,
      },
    );
  }

  function handleBufferOverflow(droppedCount: number): void {
    raiseAlert(
      "buffer-overflow",
      `Dropped ${String(droppedCount)} pending kline rows: the database has been unavailable for too long`,
      ALERT_REPEAT_MS,
    );
  }

  function handleDatabaseNotReady(error: unknown): void {
    const errorText = toSafeErrorText(error);

    const now = Date.now();

    if (lastDatabaseNotReadyLogAt === null || now - lastDatabaseNotReadyLogAt >= DATABASE_NOT_READY_LOG_INTERVAL_MS) {
      lastDatabaseNotReadyLogAt = now;
      logger.warn({ errorText }, "database not ready at start");
    } else {
      logger.debug({ errorText }, "database not ready at start");
    }

    raiseProblem(
      { key: "database-not-ready", title: "Database not ready", confirmMs: 0 },
      {
        key: "database-not-ready",
        text: `Database is not ready at start: ${errorText}. Waiting`,
        minRepeatIntervalMs: SLOW_ALERT_REPEAT_MS,
      },
    );
  }

  function handleDatabaseReady(): void {
    problemTracker.clear("database-not-ready");
  }

  function handlePauseSaveFailed(sourceAddress: string, error: unknown): void {
    const errorText = toSafeErrorText(error);

    const now = Date.now();
    const lastLogAt = lastPauseSaveFailedLogAtByAddress.get(sourceAddress);

    if (lastLogAt === undefined || now - lastLogAt >= PAUSE_SAVE_FAILED_LOG_INTERVAL_MS) {
      lastPauseSaveFailedLogAtByAddress.set(sourceAddress, now);
      logger.error({ sourceAddress, errorText }, "address pause save failed");
    } else {
      logger.debug({ sourceAddress, errorText }, "address pause save failed");
    }

    raiseProblem(
      {
        key: `pause-save-failed:${sourceAddress}`,
        title: `Address pause not stored: ${sourceAddress}`,
        confirmMs: 0,
      },
      {
        key: `pause-save-failed:${sourceAddress}`,
        text: `Could not store the pause of address ${sourceAddress}: ${errorText}. A restart may send requests to a blocked address`,
        minRepeatIntervalMs: SLOW_ALERT_REPEAT_MS,
      },
    );
  }

  function handlePauseSaved(sourceAddress: string): void {
    problemTracker.clear(`pause-save-failed:${sourceAddress}`);
  }

  function handleDataLag(verdict: DataLagVerdict): void {
    if (!verdict.isProblem) {
      problemTracker.clear("data-lag");

      return;
    }

    raiseProblem(
      { key: "data-lag", title: "Data lag", confirmMs: DATA_LAG_CONFIRM_MS },
      { key: "data-lag", text: buildDataLagText(verdict), minRepeatIntervalMs: OBSERVATION_ALERT_REPEAT_MS },
    );
  }

  function handleDataLagCheckFailed(error: unknown): void {
    raiseProblem(
      { key: "data-lag-check-failed", title: "Data lag check failing", confirmMs: 0 },
      {
        key: "data-lag-check-failed",
        text: `Data lag check cannot read the database: ${toSafeErrorText(error)}`,
        minRepeatIntervalMs: SLOW_ALERT_REPEAT_MS,
      },
    );
  }

  function handleDataLagCheckSucceeded(): void {
    problemTracker.clear("data-lag-check-failed");
  }

  function handleFatalError(error: unknown): void {
    const errorText = toSafeErrorText(error);

    logger.fatal({ errorText }, "fatal error");
    raiseAlert("fatal-error", `Fatal error: ${errorText}`, 0);
  }

  function announceStarted(announcement: StartAnnouncement): void {
    logger.info({ appVersion, ...announcement }, "started");
    raiseAlert("started", buildStartedText(appVersion, announcement), 0);
  }

  function getActiveProblemList(): ActiveProblem[] {
    return problemTracker.getActiveProblemList();
  }

  function getRecentEventList(limit: number): ProblemEvent[] {
    return problemTracker.getRecentEventList(limit);
  }

  return {
    start,
    stop,
    handleRequestFinished,
    handleSampleOutcome,
    handleWriteSucceeded,
    handleWriteFailed,
    handleSweepResult,
    handleSweepCarriedOver,
    handleSweepDuration,
    handleSweepScheduleUnavailable,
    handleSweepScheduleRestored,
    handleAddressStateChanged,
    handleClockDrift,
    handleBufferOverflow,
    handleDatabaseNotReady,
    handleDatabaseReady,
    handlePauseSaveFailed,
    handlePauseSaved,
    handleDataLag,
    handleDataLagCheckFailed,
    handleDataLagCheckSucceeded,
    handleFatalError,
    announceStarted,
    getActiveProblemList,
    getRecentEventList,
  };
}

export { createHealthMonitor };
