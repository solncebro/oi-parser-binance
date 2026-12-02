import type { Logger } from "pino";

import type { BotReportEnum, ProblemSource } from "./bot.types.js";
import type { BotDatabase } from "./botDatabase.types.js";
import type { CoverageAnalysis, LagAnalysis } from "./coverageAnalysis.types.js";
import type { SnapshotRing } from "./snapshotRing.types.js";

interface SymbolListReader {
  (): string[];
}

interface CreateBotReportsArgs {
  appStartedAtMs: number;
  pollingStartedAtMs: number;
  appVersion: string;
  sourceAddressList: string[];
  database: BotDatabase;
  snapshotRing: SnapshotRing;
  problemSource: ProblemSource;
  readSymbolList: SymbolListReader;
  logger: Logger;
}

interface BotReports {
  build(report: BotReportEnum): Promise<string>;
}

interface ReadDatabaseViewArgs {
  isCoverageNeeded: boolean;
  isLagNeeded: boolean;
}

interface DatabaseView {
  coverage: CoverageAnalysis | null;
  lag: LagAnalysis | null;
  expectedMinuteCount: number;
  databaseErrorText: string | null;
}

export type { BotReports, CreateBotReportsArgs, DatabaseView, ReadDatabaseViewArgs, SymbolListReader };
