import type { PollModeEnum } from "../shared/oiParser.types.js";

interface TelegramConfig {
  botToken: string;
  chatIdList: string[];
}

interface AppConfig {
  databaseUrl: string;
  sourceAddressList: string[];
  weightBudgetPerAddress: number;
  weightPauseThreshold: number;
  requestTimeoutMs: number;
  symbolRefreshIntervalMs: number;
  observationGapLimitMs: number;
  pollMode: PollModeEnum;
  denseWindowStartMs: number;
  denseWindowEndMs: number;
  denseSweepSharePercent: number;
  sweepEndGuardMs: number;
  flushIntervalMs: number;
  telegram: TelegramConfig | null;
  logLevel: string;
  appVersion: string;
  heartbeatFilePath: string;
}

interface IntegerSchemaArgs {
  min: number;
  max: number;
}

export type { AppConfig, IntegerSchemaArgs, TelegramConfig };
