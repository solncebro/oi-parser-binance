import type { MemoryLogger } from "../health/memoryLogger.testHelper.types.js";
import type { AlertTransport } from "../telegram/alertSender.types.js";
import type { AddressPauseStoreFactory, OiParserApp } from "./oiParserApp.types.js";
import type { ScriptedExchange } from "./scriptedExchange.testHelper.types.js";

interface CreateAppHarnessArgs {
  databaseUrl: string;
  exchange: ScriptedExchange;
  sourceAddressList: string[];
  interfaceAddressList: string[];
  flushIntervalMs?: number;
  symbolRefreshIntervalMs?: number;
  databaseRetryMs?: number;
  databaseNotReadyAlertAfterMs?: number;
  createAddressPauseStore?: AddressPauseStoreFactory;
  alertTransport?: AlertTransport;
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
