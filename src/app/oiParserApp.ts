import { setImmediate as yieldToEventLoop, setTimeout as delay } from "node:timers/promises";

import { createKlineChangeBuffer } from "../aggregation/klineChangeBuffer.js";
import { createMinuteKlineAggregator } from "../aggregation/minuteKlineAggregator.js";
import { MAX_SOCKET_COUNT } from "../binance/httpsTransport.js";
import { createAddressPauseStore } from "../database/addressPauseStore.js";
import type { AddressPauseStore, StoredAddressPause } from "../database/addressPauseStore.types.js";
import { createBotDatabase } from "../bot/botDatabase.js";
import type { BotDatabase } from "../bot/botDatabase.types.js";
import { createBotReports } from "../bot/botReports.js";
import { createCommandBot } from "../bot/commandBot.js";
import { createSnapshotRing } from "../bot/snapshotRing.js";
import { createKlineFlusher } from "../database/klineFlusher.js";
import { createKlineRetentionCleaner } from "../database/klineRetentionCleaner.js";
import type { KlineRetentionCleaner } from "../database/klineRetentionCleaner.types.js";
import { createKlineRetentionStore } from "../database/klineRetentionStore.js";
import type { KlineRetentionStore } from "../database/klineRetentionStore.types.js";
import { createKlineWriter } from "../database/klineWriter.js";
import { createDataLagMonitor } from "../health/dataLagMonitor.js";
import type { DataLagMonitor } from "../health/dataLagMonitor.types.js";
import { createDataLagQuery } from "../health/dataLagQuery.js";
import type { DataLagQuery } from "../health/dataLagQuery.types.js";
import { readDiskFreePercent } from "../health/diskSpace.js";
import { createHealthMonitor } from "../health/healthMonitor.js";
import { createMinuteSummary } from "../health/minuteSummary.js";
import type { HealthMonitor } from "../health/healthMonitor.types.js";
import type { SummaryContext } from "../health/minuteSummary.types.js";
import { createAddressChannel } from "../polling/addressChannel.js";
import { createAddressLimiter } from "../polling/addressLimiter.js";
import type { AddressLimiter } from "../polling/addressLimiter.types.js";
import { findAddressPresence } from "../polling/addressVerifier.js";
import { describePollPlan } from "../polling/pollPlan.js";
import { createAddressWorker } from "../polling/addressWorker.js";
import { createSymbolQueue } from "../polling/symbolQueue.js";
import { AddressPauseReasonEnum, ExchangeOutcomeEnum, PollModeEnum } from "../shared/oiParser.types.js";
import type {
  AddressChannelEvents,
  BinancePublicClient,
  KlineWriter,
  OiSample,
  RequestReport,
} from "../shared/oiParser.types.js";
import { createAlertSender } from "../telegram/alertSender.js";
import type { DrainableAlertSender } from "../telegram/alertSender.types.js";
import { createTelegramBot } from "../telegram/telegramBot.js";
import type { TelegramBot } from "../telegram/telegramBot.types.js";
import { createExchangeHousekeeping, reportClockDrift } from "./exchangeHousekeeping.js";
import type {
  AddressRuntime,
  AssembledParts,
  AssemblePartsArgs,
  CreateOiParserAppArgs,
  DatabaseReadyState,
  OiParserApp,
  StartCommandBotArgs,
} from "./oiParserApp.types.js";
import { createPausePersistence } from "./pausePersistence.js";
import { ReportedStartError } from "./reportedStartError.js";
import { runShutdownStepList } from "./shutdownSteps.js";
import type { ShutdownStep } from "./shutdownSteps.types.js";

const MAX_PENDING_ROW_COUNT = 250_000;
const DATABASE_RETRY_MS = 5000;
const DATABASE_NOT_READY_ALERT_AFTER_MS = 30_000;
const DATABASE_NOT_READY_WARN_INTERVAL_MS = 60_000;
const SYMBOL_LIST_RETRY_MS = 5000;
const ALERT_DRAIN_WAIT_MS = 5000;
const PAUSE_SAVE_WAIT_MS = 2000;
const RESTORED_PAUSE_DETAIL = "restored after restart";
const PERSISTED_OUTCOME_SET = new Set<ExchangeOutcomeEnum>([
  ExchangeOutcomeEnum.Banned,
  ExchangeOutcomeEnum.RateLimited,
  ExchangeOutcomeEnum.Forbidden,
]);
const DISK_CHECK_PATH = "/";
const CONNECTION_STRING_PATTERN = /postgres(ql)?:\/\/\S+/gi;

function toSafeErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);

  return text.replace(CONNECTION_STRING_PATTERN, "postgres://***");
}

function createEmptySummaryContext(): SummaryContext {
  return { symbolCount: 0, pendingRowCount: 0, activeAddressCount: 0, pausedAddressList: [] };
}

async function waitWithLimit(waitedPromise: Promise<unknown>, limitMs: number): Promise<void> {
  const timeoutController = new AbortController();
  const timeoutPromise = delay(limitMs, undefined, { signal: timeoutController.signal }).catch(() => undefined);

  await Promise.race([waitedPromise, timeoutPromise]);

  timeoutController.abort();
}

async function waitForAlertDrain(alertSender: DrainableAlertSender): Promise<void> {
  await waitWithLimit(alertSender.drain(), ALERT_DRAIN_WAIT_MS);
}

function createOiParserApp(args: CreateOiParserAppArgs): OiParserApp {
  const { config, logger, dependencies } = args;
  const databaseRetryMs = dependencies.databaseRetryMs ?? DATABASE_RETRY_MS;
  const databaseNotReadyAlertAfterMs = dependencies.databaseNotReadyAlertAfterMs ?? DATABASE_NOT_READY_ALERT_AFTER_MS;
  const stopController = new AbortController();
  const clientList: BinancePublicClient[] = [];
  const snapshotRing = createSnapshotRing();
  let writer: KlineWriter | null = null;
  let pauseStore: AddressPauseStore | null = null;
  let alertSender: DrainableAlertSender | null = null;
  let healthMonitor: HealthMonitor | null = null;
  let telegramBot: TelegramBot | null = null;
  let botDatabase: BotDatabase | null = null;
  let dataLagMonitor: DataLagMonitor | null = null;
  let dataLagQuery: DataLagQuery | null = null;
  let klineRetentionCleaner: KlineRetentionCleaner | null = null;
  let klineRetentionStore: KlineRetentionStore | null = null;
  let parts: AssembledParts | null = null;
  let startPromise: Promise<void> | null = null;
  let stopPromise: Promise<void> | null = null;
  let databaseNotReadySince: number | null = null;
  let databaseNotReadyLastWarnAt: number | null = null;

  function waitOrStop(delayMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      function finish(): void {
        clearTimeout(timer);
        stopController.signal.removeEventListener("abort", finish);
        resolve();
      }

      const timer = setTimeout(finish, delayMs);

      stopController.signal.addEventListener("abort", finish, { once: true });

      if (isStopRequested()) {
        finish();
      }
    });
  }

  function isStopRequested(): boolean {
    return stopController.signal.aborted;
  }

  async function readDatabaseState(activeWriter: KlineWriter): Promise<DatabaseReadyState | null> {
    await activeWriter.verifySchema();

    if (isStopRequested()) {
      return null;
    }

    const activePauseStore =
      pauseStore ??
      (dependencies.createAddressPauseStore ?? createAddressPauseStore)({
        databaseUrl: config.databaseUrl,
      });

    pauseStore = activePauseStore;

    await activePauseStore.verifySchema();

    if (isStopRequested()) {
      return null;
    }

    const storedPauseList = await activePauseStore.loadActivePauseList(Date.now());

    return isStopRequested() ? null : { pauseStore: activePauseStore, storedPauseList };
  }

  function handleDatabaseNotReady(error: unknown, activeHealthMonitor: HealthMonitor): void {
    const now = Date.now();
    const notReadySince = databaseNotReadySince ?? now;
    const isWarnDue =
      databaseNotReadyLastWarnAt === null || now - databaseNotReadyLastWarnAt >= DATABASE_NOT_READY_WARN_INTERVAL_MS;
    const errorText = toSafeErrorText(error);

    databaseNotReadySince = notReadySince;

    if (isWarnDue) {
      databaseNotReadyLastWarnAt = now;
      logger.warn({ errorText }, "Database is not ready, waiting");
    } else {
      logger.debug({ errorText }, "Database is still not ready, waiting");
    }

    if (now - notReadySince > databaseNotReadyAlertAfterMs) {
      activeHealthMonitor.handleDatabaseNotReady(error);
    }
  }

  async function waitForDatabaseReady(
    activeWriter: KlineWriter,
    activeHealthMonitor: HealthMonitor,
  ): Promise<DatabaseReadyState | null> {
    while (!isStopRequested()) {
      try {
        return await readDatabaseState(activeWriter);
      } catch (error) {
        handleDatabaseNotReady(error, activeHealthMonitor);
      }

      await waitOrStop(databaseRetryMs);
    }

    return null;
  }

  function createAddressRuntime(
    sourceAddress: string,
    events: AddressChannelEvents,
    storedPause: StoredAddressPause | undefined,
  ): AddressRuntime {
    const client = dependencies.createClient(sourceAddress);

    clientList.push(client);

    const limiter = createAddressLimiter({ sourceAddress, weightPauseThreshold: config.weightPauseThreshold });

    if (storedPause !== undefined) {
      limiter.restorePause(storedPause.pausedUntil, storedPause.reason);
    }

    const channel = createAddressChannel({ client, limiter, events, maxInFlightCount: MAX_SOCKET_COUNT });

    return { channel, limiter };
  }

  function assembleParts(assembleArgs: AssemblePartsArgs): AssembledParts {
    const { healthMonitor: activeHealthMonitor } = assembleArgs;
    const restoredPauseList = assembleArgs.storedPauseList.filter((storedPause) =>
      assembleArgs.presentAddressList.includes(storedPause.sourceAddress),
    );
    const restoredPauseByAddress = new Map(
      restoredPauseList.map((storedPause) => [storedPause.sourceAddress, storedPause]),
    );
    const aggregator = createMinuteKlineAggregator({ observationGapLimitMs: config.observationGapLimitMs });
    const buffer = createKlineChangeBuffer({
      maxPendingCount: MAX_PENDING_ROW_COUNT,
      onOverflow: (droppedCount) => {
        activeHealthMonitor.handleBufferOverflow(droppedCount);
      },
    });

    const flusher = createKlineFlusher({
      buffer,
      writer: assembleArgs.writer,
      flushIntervalMs: config.flushIntervalMs,
      events: {
        onWriteSucceeded: (result) => {
          activeHealthMonitor.handleWriteSucceeded(result);
        },
        onWriteFailed: (error) => {
          activeHealthMonitor.handleWriteFailed(error);
        },
      },
    });
    const queue = createSymbolQueue();
    const pausePersistence = createPausePersistence({
      store: assembleArgs.pauseStore,
      savedPauseList: assembleArgs.storedPauseList,
      alertSender: assembleArgs.alertSender,
      onSaveFailed: (sourceAddress, error) => {
        activeHealthMonitor.handlePauseSaveFailed(sourceAddress, error);
      },
      onSaved: (sourceAddress) => {
        activeHealthMonitor.handlePauseSaved(sourceAddress);
      },
    });
    const limiterBySourceAddress = new Map<string, AddressLimiter>();

    function persistExchangePause(report: RequestReport): void {
      if (!PERSISTED_OUTCOME_SET.has(report.outcome)) {
        return;
      }

      const now = Date.now();

      pausePersistence.observeExchangePause({
        sourceAddress: report.sourceAddress,
        exchangePause: limiterBySourceAddress.get(report.sourceAddress)?.getExchangePause(now) ?? null,
        now,
      });
    }

    const channelEvents: AddressChannelEvents = {
      onRequestFinished: (report) => {
        persistExchangePause(report);
        activeHealthMonitor.handleRequestFinished(report);
      },
      onAddressStateChanged: (change) => {
        activeHealthMonitor.handleAddressStateChanged(change);
      },
    };
    const addressRuntimeList = assembleArgs.presentAddressList.map((sourceAddress) =>
      createAddressRuntime(sourceAddress, channelEvents, restoredPauseByAddress.get(sourceAddress)),
    );

    for (const runtime of addressRuntimeList) {
      limiterBySourceAddress.set(runtime.channel.sourceAddress, runtime.limiter);
    }

    function handleSample(sample: OiSample): void {
      const outcome = aggregator.applySample(sample);

      buffer.addChangeList(outcome.changeList);
      activeHealthMonitor.handleSampleOutcome(outcome);
    }

    const workerList = addressRuntimeList.map((runtime, addressIndex) =>
      createAddressWorker({
        channel: runtime.channel,
        queue,
        weightBudgetPerAddress: config.weightBudgetPerAddress,
        onSample: handleSample,
        logger,
        sweep:
          config.pollMode === PollModeEnum.Sweep
            ? {
                addressIndex,
                addressCount: addressRuntimeList.length,
                denseWindowStartMs: config.denseWindowStartMs,
                denseWindowEndMs: config.denseWindowEndMs,
                denseSweepSharePercent: config.denseSweepSharePercent,
                endGuardMs: config.sweepEndGuardMs,
                maxInFlightCount: MAX_SOCKET_COUNT,
                onSweepResult: (result) => {
                  activeHealthMonitor.handleSweepResult(result);
                },
                onSweepDuration: (durationMs) => {
                  activeHealthMonitor.handleSweepDuration(durationMs);
                },
                onSweepCarriedOver: (count) => {
                  activeHealthMonitor.handleSweepCarriedOver(count);
                },
                onScheduleUnavailable: (detail) => {
                  activeHealthMonitor.handleSweepScheduleUnavailable(detail);
                },
                onScheduleRestored: () => {
                  activeHealthMonitor.handleSweepScheduleRestored();
                },
              }
            : undefined,
      }),
    );

    function readSummaryContext(): SummaryContext {
      const now = Date.now();
      const pausedRuntimeList = addressRuntimeList.filter((runtime) => !runtime.limiter.isSendAllowed(now));

      return {
        symbolCount: queue.getSize(),
        pendingRowCount: buffer.getPendingCount(),
        activeAddressCount: addressRuntimeList.length - pausedRuntimeList.length,
        pausedAddressList: [
          ...assembleArgs.missingAddressList,
          ...pausedRuntimeList.map((runtime) => runtime.channel.sourceAddress),
        ],
      };
    }

    activeHealthMonitor.start();

    for (const missingAddress of assembleArgs.missingAddressList) {
      activeHealthMonitor.handleAddressStateChanged({
        sourceAddress: missingAddress,
        reason: AddressPauseReasonEnum.MissingOnInterface,
        pausedUntil: null,
        isResumed: false,
        detail: null,
      });
    }

    for (const restoredPause of restoredPauseList) {
      activeHealthMonitor.handleAddressStateChanged({
        sourceAddress: restoredPause.sourceAddress,
        reason: restoredPause.reason,
        pausedUntil: restoredPause.pausedUntil,
        isResumed: false,
        detail: RESTORED_PAUSE_DETAIL,
      });
    }

    const housekeeping = createExchangeHousekeeping({
      channelList: addressRuntimeList.map((runtime) => runtime.channel),
      queue,
      aggregator,
      healthMonitor: activeHealthMonitor,
      logger,
      refreshIntervalMs: config.symbolRefreshIntervalMs,
    });

    return {
      aggregator,
      buffer,
      queue,
      flusher,
      housekeeping,
      pausePersistence,
      readSummaryContext,
      addressRuntimeList,
      workerList,
    };
  }

  async function probeServerTime(assembled: AssembledParts, activeHealthMonitor: HealthMonitor): Promise<void> {
    for (const runtime of assembled.addressRuntimeList) {
      if (isStopRequested()) {
        return;
      }

      const response = await runtime.channel.send((client) => client.fetchServerTime());

      if (response !== null) {
        reportClockDrift(response, activeHealthMonitor);
      }
    }
  }

  async function loadInitialSymbolList(assembled: AssembledParts): Promise<void> {
    while (!isStopRequested()) {
      if (await assembled.housekeeping.refreshSymbolList()) {
        return;
      }

      await waitOrStop(SYMBOL_LIST_RETRY_MS);
    }
  }

  async function sendNoAddressAlert(sender: DrainableAlertSender, text: string): Promise<void> {
    sender.sendAlert({ key: "fatal-no-address", text, minRepeatIntervalMs: 0 });
    await waitForAlertDrain(sender);
  }

  function startCommandBot(botArgs: StartCommandBotArgs): void {
    if (telegramBot === null || config.telegram === null) {
      return;
    }

    const { assembled } = botArgs;
    const activeDatabase = (dependencies.createBotDatabase ?? createBotDatabase)({ databaseUrl: config.databaseUrl });
    const activeCommandBot = createCommandBot({
      chatIdList: config.telegram.chatIdList,
      reports: createBotReports({
        appStartedAtMs: botArgs.appStartedAtMs,
        pollingStartedAtMs: botArgs.pollingStartedAtMs,
        appVersion: config.appVersion,
        sourceAddressList: config.sourceAddressList,
        database: activeDatabase,
        snapshotRing,
        problemSource: botArgs.problemSource,
        readSymbolList: () => assembled.queue.getTakeableSymbolList(),
        logger,
      }),
      logger,
    });

    botDatabase = activeDatabase;
    telegramBot.start(activeCommandBot);
  }

  function startDataLagMonitor(assembled: AssembledParts, activeHealthMonitor: HealthMonitor): void {
    const activeQuery = (dependencies.createDataLagQuery ?? createDataLagQuery)({ databaseUrl: config.databaseUrl });
    const startedAtMs = Date.now();

    dataLagQuery = activeQuery;
    dataLagMonitor = createDataLagMonitor({
      readLatestRowTimeList: () => activeQuery.readLatestRowTimeList(),
      getSymbolList: () => assembled.queue.getTakeableSymbolList(),
      getUptimeMs: () => Date.now() - startedAtMs,
      healthMonitor: activeHealthMonitor,
      logger,
    });
    dataLagMonitor.start();
  }

  function startKlineRetention(): void {
    const activeStore = (dependencies.createKlineRetentionStore ?? createKlineRetentionStore)({
      databaseUrl: config.databaseUrl,
    });

    klineRetentionStore = activeStore;
    klineRetentionCleaner = createKlineRetentionCleaner({ store: activeStore, logger });
    klineRetentionCleaner.start();
  }

  async function runStartSteps(): Promise<boolean> {
    if (stopPromise !== null) {
      throw new Error("The application is already stopped");
    }

    const appStartedAtMs = Date.now();

    telegramBot = config.telegram === null ? null : createTelegramBot({ telegram: config.telegram, logger });

    const activeAlertSender = createAlertSender({
      transport: dependencies.alertTransport ?? telegramBot,
      logger,
    });

    alertSender = activeAlertSender;

    const activeHealthMonitor = createHealthMonitor({
      summary: createMinuteSummary(),
      alertSender: activeAlertSender,
      logger,
      appVersion: config.appVersion,
      heartbeatFilePath: config.heartbeatFilePath,
      getSummaryContext: () => parts?.readSummaryContext() ?? createEmptySummaryContext(),
      readDiskFreePercent: () => readDiskFreePercent(DISK_CHECK_PATH),
      observationGapLimitMs: config.observationGapLimitMs,
      onMinuteSnapshot: (snapshot) => {
        snapshotRing.add(snapshot);
      },
    });

    healthMonitor = activeHealthMonitor;

    const activeWriter = createKlineWriter({ databaseUrl: config.databaseUrl });

    writer = activeWriter;

    const databaseState = await waitForDatabaseReady(activeWriter, activeHealthMonitor);

    if (databaseState === null || isStopRequested()) {
      return false;
    }

    activeHealthMonitor.handleDatabaseReady();

    const presence = findAddressPresence({
      sourceAddressList: config.sourceAddressList,
      interfaceAddressList: dependencies.readInterfaceAddressList(),
    });

    if (presence.presentAddressList.length === 0) {
      const noAddressText = `No source address from SOURCE_ADDRESS_LIST is present on the network interfaces: ${config.sourceAddressList.join(", ")}`;

      await sendNoAddressAlert(activeAlertSender, noAddressText);

      if (isStopRequested()) {
        return false;
      }

      throw new ReportedStartError(noAddressText);
    }

    const assembled = assembleParts({
      writer: activeWriter,
      pauseStore: databaseState.pauseStore,
      storedPauseList: databaseState.storedPauseList,
      healthMonitor: activeHealthMonitor,
      alertSender: activeAlertSender,
      presentAddressList: presence.presentAddressList,
      missingAddressList: presence.missingAddressList,
    });

    parts = assembled;
    assembled.flusher.start();

    await probeServerTime(assembled, activeHealthMonitor);

    if (isStopRequested()) {
      return false;
    }

    await loadInitialSymbolList(assembled);

    if (isStopRequested()) {
      return false;
    }

    const pollingStartedAtMs = Date.now();

    for (const worker of assembled.workerList) {
      worker.start();
    }

    const pollPlan = describePollPlan({
      pollMode: config.pollMode,
      addressCount: assembled.addressRuntimeList.length,
      symbolCount: assembled.queue.getSize(),
      weightBudgetPerAddress: config.weightBudgetPerAddress,
      denseWindowStartMs: config.denseWindowStartMs,
      denseWindowEndMs: config.denseWindowEndMs,
      denseSweepSharePercent: config.denseSweepSharePercent,
      sweepEndGuardMs: config.sweepEndGuardMs,
    });

    if (config.pollMode === PollModeEnum.Sweep) {
      logger.info({ ...pollPlan }, "Sweep schedule");
    }

    assembled.housekeeping.start();
    activeHealthMonitor.announceStarted({
      usableAddressList: presence.presentAddressList,
      missingAddressList: presence.missingAddressList,
      symbolCount: assembled.queue.getSize(),
      pollPlan,
    });
    startCommandBot({
      assembled,
      problemSource: activeHealthMonitor,
      appStartedAtMs,
      pollingStartedAtMs,
    });
    startDataLagMonitor(assembled, activeHealthMonitor);
    startKlineRetention();

    return true;
  }

  async function runStart(): Promise<void> {
    const isStarted = await runStartSteps();

    if (!isStarted) {
      logger.info("Application start interrupted by stop request");
    }
  }

  function start(): Promise<void> {
    startPromise ??= runStart();

    return startPromise;
  }

  async function reportFatalError(error: unknown): Promise<void> {
    try {
      healthMonitor?.handleFatalError(error);

      if (alertSender !== null) {
        await waitForAlertDrain(alertSender);
      }
    } catch (reportError) {
      logger.error({ errorText: toSafeErrorText(reportError) }, "Reporting the fatal error failed");
    }
  }

  async function waitForAlertDrainIfCreated(): Promise<void> {
    if (alertSender !== null) {
      await waitForAlertDrain(alertSender);
    }
  }

  function buildStopStepList(): ShutdownStep[] {
    return [
      {
        label: "housekeeping and start waits",
        run: () => {
          stopController.abort();
          parts?.housekeeping.stop();
        },
      },
      {
        label: "pending start",
        run: async () => {
          await startPromise?.catch(() => undefined);
        },
      },
      {
        label: "address workers",
        run: async () => {
          await Promise.all((parts?.workerList ?? []).map((worker) => worker.stop()));
        },
      },
      {
        label: "exchange clients",
        run: async () => {
          for (const client of clientList) {
            client.destroy();
          }

          await yieldToEventLoop();
        },
      },
      {
        label: "address pause saves",
        run: async () => {
          if (parts !== null) {
            await waitWithLimit(parts.pausePersistence.stop(), PAUSE_SAVE_WAIT_MS);
          }
        },
      },
      {
        label: "kline flusher",
        run: async () => {
          await parts?.flusher.stop();
        },
      },
      {
        label: "telegram bot",
        run: async () => {
          await telegramBot?.stop();
          await botDatabase?.close();
        },
      },
      {
        label: "data lag monitor",
        run: async () => {
          dataLagMonitor?.stop();
          await dataLagQuery?.close();
        },
      },
      {
        label: "kline retention",
        run: async () => {
          klineRetentionCleaner?.stop();
          await klineRetentionStore?.close();
        },
      },
      {
        label: "health monitor",
        run: () => {
          healthMonitor?.stop();
        },
      },
      { label: "alert sender", run: waitForAlertDrainIfCreated },
      {
        label: "address pause store",
        run: async () => {
          await pauseStore?.close();
        },
      },
      {
        label: "database writer",
        run: async () => {
          await writer?.close();
        },
      },
    ];
  }

  async function runStop(): Promise<void> {
    await runShutdownStepList(buildStopStepList(), (label, error) => {
      logger.error({ step: label, errorText: toSafeErrorText(error) }, "Shutdown step failed");
    });
  }

  function stop(): Promise<void> {
    stopPromise ??= runStop();

    return stopPromise;
  }

  return { start, stop, reportFatalError };
}

export { createOiParserApp };
