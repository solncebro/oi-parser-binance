import type { PollModeEnum } from "../shared/oiParser.types.js";
import type { TelegramConfig } from "../config/env.types.js";
import type { MemoryLogger } from "../health/memoryLogger.testHelper.types.js";
import type { AlertTransport } from "../telegram/alertSender.types.js";
import type {
  AddressPauseStoreFactory,
  DataLagQueryFactory,
  KlineRetentionStoreFactory,
  OiParserApp,
  BotDatabaseFactory,
} from "./oiParserApp.types.js";
import type { ScriptedExchange } from "./scriptedExchange.testHelper.types.js";

interface CreateAppHarnessArgs {
  databaseUrl: string;
  exchange: ScriptedExchange;
  sourceAddressList: string[];
  interfaceAddressList: string[];
  flushIntervalMs?: number;
  pollMode?: PollModeEnum;
  weightBudgetPerAddress?: number;
  symbolRefreshIntervalMs?: number;
  databaseRetryMs?: number;
  databaseNotReadyAlertAfterMs?: number;
  createAddressPauseStore?: AddressPauseStoreFactory;
  alertTransport?: AlertTransport;
  telegram?: TelegramConfig;
  isAlertSentByTelegramBot?: boolean;
  createBotDatabase?: BotDatabaseFactory;
  createDataLagQuery?: DataLagQueryFactory;
  createKlineRetentionStore?: KlineRetentionStoreFactory;
}

interface AppHarness {
  app: OiParserApp;
  alertTextList: string[];
  memoryLogger: MemoryLogger;
  createdClientAddressList: string[];
  dispose(): Promise<void>;
}

interface WaitUntilArgs {
  isReady(): boolean | Promise<boolean>;
  timeoutMs: number;
  description: string;
}

interface ExpectedKline {
  symbol: string;
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type { AppHarness, CreateAppHarnessArgs, ExpectedKline, WaitUntilArgs };
