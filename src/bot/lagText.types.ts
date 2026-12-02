import type { LagAnalysis } from "./coverageAnalysis.types.js";

interface BuildLagTextArgs {
  nowMs: number;
  lag: LagAnalysis | null;
  databaseErrorText: string | null;
}

interface BuildLagBodyArgs {
  lag: LagAnalysis;
  shownCount: number;
}

export type { BuildLagBodyArgs, BuildLagTextArgs };
