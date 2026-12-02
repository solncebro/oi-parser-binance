import type { MinuteSummarySnapshot } from "../health/minuteSummary.types.js";
import type { ActiveProblem } from "./bot.types.js";
import type { CoverageAnalysis, LagAnalysis } from "./coverageAnalysis.types.js";

interface BuildStatusTextArgs {
  nowMs: number;
  appVersion: string;
  uptimeMs: number;
  sourceAddressList: string[];
  snapshotList: MinuteSummarySnapshot[];
  symbolCount: number;
  activeProblemList: ActiveProblem[];
  coverage: CoverageAnalysis | null;
  lag: LagAnalysis | null;
  databaseErrorText: string | null;
}

export type { BuildStatusTextArgs };
