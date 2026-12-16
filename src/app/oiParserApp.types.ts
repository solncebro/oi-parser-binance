import type { Logger } from "pino";

import type { AppConfig } from "../config/env.types.js";
import type {
  AddressPauseStore,
  CreateAddressPauseStoreArgs,
  StoredAddressPause,
} from "../database/addressPauseStore.types.js";
import type { KlineFlusher } from "../database/klineFlusher.types.js";
import type { CreateKlineRetentionStoreArgs, KlineRetentionStore } from "../database/klineRetentionStore.types.js";
import type { CreateDataLagQueryArgs, DataLagQuery } from "../health/dataLagQuery.types.js";
import type { ProblemSource } from "../bot/bot.types.js";
import type { BotDatabase, CreateBotDatabaseArgs } from "../bot/botDatabase.types.js";
import type { HealthMonitor } from "../health/healthMonitor.types.js";
import type { SummaryContext } from "../health/minuteSummary.types.js";
import type { AddressLimiter } from "../polling/addressLimiter.types.js";
import type { AddressWorker } from "../polling/addressWorker.types.js";
import type { SymbolQueue } from "../polling/symbolQueue.types.js";
import type {
  AddressChannel,
  AlertSender,
  BinancePublicClient,
  KlineChangeBuffer,
  KlineWriter,
  MinuteKlineAggregator,
} from "../shared/oiParser.types.js";
import type { AlertTransport } from "../telegram/alertSender.types.js";
import type { ExchangeHousekeeping } from "./exchangeHousekeeping.types.js";
import type { PausePersistence } from "./pausePersistence.types.js";

interface ClientFactory {
  (sourceAddress: string): BinancePublicClient;
}

interface InterfaceAddressReader {
  (): string[];
}

interface AddressPauseStoreFactory {
  (args: CreateAddressPauseStoreArgs): AddressPauseStore;
}

interface BotDatabaseFactory {
  (args: CreateBotDatabaseArgs): BotDatabase;
}

interface DataLagQueryFactory {
  (args: CreateDataLagQueryArgs): DataLagQuery;
}

interface KlineRetentionStoreFactory {
  (args: CreateKlineRetentionStoreArgs): KlineRetentionStore;
}

interface AppDependencies {
  createClient: ClientFactory;
  readInterfaceAddressList: InterfaceAddressReader;
  alertTransport: AlertTransport | null;
  createAddressPauseStore?: AddressPauseStoreFactory;
  createBotDatabase?: BotDatabaseFactory;
  createDataLagQuery?: DataLagQueryFactory;
  createKlineRetentionStore?: KlineRetentionStoreFactory;
  databaseRetryMs?: number;
  databaseNotReadyAlertAfterMs?: number;
}

interface CreateOiParserAppArgs {
  config: AppConfig;
  logger: Logger;
  dependencies: AppDependencies;
}

interface OiParserApp {
  start(): Promise<void>;
  stop(): Promise<void>;
  reportFatalError(error: unknown): Promise<void>;
}

interface AddressRuntime {
  channel: AddressChannel;
  limiter: AddressLimiter;
}

interface AssembledParts {
  aggregator: MinuteKlineAggregator;
  buffer: KlineChangeBuffer;
  queue: SymbolQueue;
  flusher: KlineFlusher;
  housekeeping: ExchangeHousekeeping;
  pausePersistence: PausePersistence;
  readSummaryContext(): SummaryContext;
  addressRuntimeList: AddressRuntime[];
  workerList: AddressWorker[];
}

interface StartCommandBotArgs {
  assembled: AssembledParts;
  problemSource: ProblemSource;
  appStartedAtMs: number;
  pollingStartedAtMs: number;
}

interface DatabaseReadyState {
  pauseStore: AddressPauseStore;
  storedPauseList: StoredAddressPause[];
}

interface AssemblePartsArgs {
  writer: KlineWriter;
  pauseStore: AddressPauseStore;
  storedPauseList: StoredAddressPause[];
  healthMonitor: HealthMonitor;
  alertSender: AlertSender;
  presentAddressList: string[];
  missingAddressList: string[];
}

export type {
  AddressPauseStoreFactory,
  BotDatabaseFactory,
  AddressRuntime,
  AssembledParts,
  AssemblePartsArgs,
  CreateOiParserAppArgs,
  DatabaseReadyState,
  DataLagQueryFactory,
  KlineRetentionStoreFactory,
  OiParserApp,
  StartCommandBotArgs,
};
