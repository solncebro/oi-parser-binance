import type { Logger } from "pino";

import type { HealthMonitor } from "./healthMonitor.types.js";

interface LatestRowTime {
  symbol: string;
  lastTimeMs: number;
}

interface LatestRowTimes {
  serverNowMs: number;
  rowList: LatestRowTime[];
}

interface LatestRowTimeReader {
  (): Promise<LatestRowTimes>;
}

interface SymbolListReader {
  (): string[];
}

interface UptimeReader {
  (): number;
}

interface SymbolLag {
  symbol: string;
  lagMs: number;
}

interface EvaluateDataLagInput {
  latestRowTimes: LatestRowTimes;
  symbolList: string[];
}

interface DataLagVerdict {
  isProblem: boolean;
  medianLagMs: number;
  laggardCount: number;
  worstList: SymbolLag[];
}

interface CreateDataLagMonitorArgs {
  readLatestRowTimeList: LatestRowTimeReader;
  getSymbolList: SymbolListReader;
  getUptimeMs: UptimeReader;
  healthMonitor: Pick<HealthMonitor, "handleDataLag" | "handleDataLagCheckFailed" | "handleDataLagCheckSucceeded">;
  logger: Logger;
  intervalMs?: number;
}

interface DataLagMonitor {
  start(): void;
  stop(): void;
}

export type {
  CreateDataLagMonitorArgs,
  DataLagMonitor,
  DataLagVerdict,
  EvaluateDataLagInput,
  LatestRowTime,
  LatestRowTimeReader,
  LatestRowTimes,
  SymbolLag,
  SymbolListReader,
  UptimeReader,
};
