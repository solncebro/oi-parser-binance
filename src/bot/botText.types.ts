import type { MinuteSummarySnapshot } from "../health/minuteSummary.types.js";
import type { ActiveProblem, ProblemEvent } from "./bot.types.js";
import type { CoverageAnalysis, LagAnalysis } from "./coverageAnalysis.types.js";

interface BuildStatusTextArgs {
  nowMs: number;
  appVersion: string;
  uptimeMs: number;
  sourceAddressList: string[];
  snapshotList: MinuteSummarySnapshot[];
  symbolCount: number;
  activeProblemCount: number;
  coverage: CoverageAnalysis | null;
  lag: LagAnalysis | null;
  databaseErrorText: string | null;
}

interface BuildGapsTextArgs {
  expectedMinuteCount: number;
  coverage: CoverageAnalysis | null;
  databaseErrorText: string | null;
}

interface BuildLagTextArgs {
  lag: LagAnalysis | null;
  databaseErrorText: string | null;
}

interface BuildProblemsTextArgs {
  activeProblemList: ActiveProblem[];
  eventList: ProblemEvent[];
}

interface BuildGapsBodyArgs {
  coverage: CoverageAnalysis;
  expectedMinuteCount: number;
  shownCount: number;
}

interface BuildLagBodyArgs {
  lag: LagAnalysis;
  shownCount: number;
}

interface BuildProblemsBodyArgs {
  activeProblemList: ActiveProblem[];
  eventList: ProblemEvent[];
  shownCount: number;
}

export type {
  BuildGapsBodyArgs,
  BuildGapsTextArgs,
  BuildLagBodyArgs,
  BuildLagTextArgs,
  BuildProblemsBodyArgs,
  BuildProblemsTextArgs,
  BuildStatusTextArgs,
};
