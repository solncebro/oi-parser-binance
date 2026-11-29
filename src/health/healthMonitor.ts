import { AddressPauseReasonEnum, ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { AddressStateChange, KlineWriteResult, RequestReport, SampleOutcome } from "../shared/oiParser.types.js";
import { getMinuteStart, MINUTE_MS } from "../shared/time.js";
import { writeHeartbeat } from "./heartbeat.js";
import type { CreateHealthMonitorArgs, HealthMonitor, StartAnnouncement } from "./healthMonitor.types.js";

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
const CONNECTION_STRING_PATTERN = /postgres(ql)?:\/\/\S+/gi;

function toSafeErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);

  return text.replace(CONNECTION_STRING_PATTERN, "postgres://***").slice(0, MAX_ERROR_TEXT_LENGTH);
}

function buildStartedText(appVersion: string, announcement: StartAnnouncement): string {
  const baseText = `Started: version ${appVersion}, addresses ${announcement.usableAddressList.join(", ")}, symbols ${String(announcement.symbolCount)}`;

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

  const untilText = change.pausedUntil === null ? "" : ` until ${new Date(change.pausedUntil).toISOString()}`;

  return `Address ${change.sourceAddress} paused: ${change.reason}${untilText}${detailText}`;
}

function buildAddressAlertKey(change: AddressStateChange): string {
  const baseKey = `address:${change.sourceAddress}:${change.reason}`;

  if (change.reason === AddressPauseReasonEnum.Banned && change.pausedUntil === null) {
    return `${baseKey}:disabled`;
  }

  return baseKey;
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
  } = args;
  let isRunning = false;
  let lastOkResponseAt = 0;
  let summaryTimer: NodeJS.Timeout | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let diskTimer: NodeJS.Timeout | null = null;
  let lastDatabaseNotReadyLogAt: number | null = null;
  const lastPauseSaveFailedLogAtByAddress = new Map<string, number>();

  function raiseAlert(key: string, text: string, minRepeatIntervalMs: number): void {
    alertSender.sendAlert({ key, text, minRepeatIntervalMs });
  }

  function checkExchangeSilence(): void {
    const silenceMs = Date.now() - lastOkResponseAt;

    if (silenceMs > EXCHANGE_SILENCE_LIMIT_MS) {
      raiseAlert(
        "exchange-silent",
        `No successful exchange responses for ${String(Math.floor(silenceMs / 1000))} s`,
        ALERT_REPEAT_MS,
      );
    }
  }

  function checkObservationGap(pollGapP99Ms: number | null): void {
    if (pollGapP99Ms === null || pollGapP99Ms <= observationGapLimitMs) {
      return;
    }

    raiseAlert(
      "observation-gap",
      `Polling gap (99th percentile ${String(Math.floor(pollGapP99Ms / 1000))} s) exceeds the observation limit ${String(Math.floor(observationGapLimitMs / 1000))} s: kline rows are not created for affected symbols`,
      OBSERVATION_ALERT_REPEAT_MS,
    );
  }

  function runSummaryPass(): void {
    const now = Date.now();

    summaryTimer = setTimeout(runSummaryPass, getMinuteStart(now + EARLY_FIRE_TOLERANCE_MS) + MINUTE_MS - now);

    try {
      const snapshot = summary.takeSnapshot(getSummaryContext());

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
          if (isRunning && freePercent < DISK_FREE_LIMIT_PERCENT) {
            raiseAlert(
              "disk-space",
              `Disk free space is ${(Math.floor(freePercent * 10) / 10).toFixed(1)}% (limit ${String(DISK_FREE_LIMIT_PERCENT)}%)`,
              SLOW_ALERT_REPEAT_MS,
            );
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
    }
  }

  function handleSampleOutcome(outcome: SampleOutcome): void {
    summary.recordSampleOutcome(outcome);
  }

  function handleWriteSucceeded(result: KlineWriteResult): void {
    summary.recordWrite(result);
  }

  function handleWriteFailed(error: unknown): void {
    const errorText = toSafeErrorText(error);

    summary.recordWriteFailure();
    logger.error({ errorText }, "database write failed");
    raiseAlert("database-write-failed", `Database write failed: ${errorText}`, ALERT_REPEAT_MS);
  }

  function handleAddressStateChanged(change: AddressStateChange): void {
    if (change.isResumed) {
      logger.info({ change }, "address resumed");

      return;
    }

    logger.warn({ change }, "address paused");
    raiseAlert(buildAddressAlertKey(change), buildAddressAlertText(change), ALERT_REPEAT_MS);
  }

  function handleClockDrift(driftMs: number): void {
    if (Math.abs(driftMs) > CLOCK_DRIFT_LIMIT_MS) {
      raiseAlert(
        "clock-drift",
        `Server clock differs from the exchange by ${String(Math.round(Math.abs(driftMs)))} ms (limit ${String(CLOCK_DRIFT_LIMIT_MS)} ms)`,
        SLOW_ALERT_REPEAT_MS,
      );
    }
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

    raiseAlert("database-not-ready", `Database is not ready at start: ${errorText}. Waiting`, SLOW_ALERT_REPEAT_MS);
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

    raiseAlert(
      `pause-save-failed:${sourceAddress}`,
      `Could not store the pause of address ${sourceAddress}: ${errorText}. A restart may send requests to a blocked address`,
      SLOW_ALERT_REPEAT_MS,
    );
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

  return {
    start,
    stop,
    handleRequestFinished,
    handleSampleOutcome,
    handleWriteSucceeded,
    handleWriteFailed,
    handleAddressStateChanged,
    handleClockDrift,
    handleBufferOverflow,
    handleDatabaseNotReady,
    handlePauseSaveFailed,
    handleFatalError,
    announceStarted,
  };
}

export { createHealthMonitor };
