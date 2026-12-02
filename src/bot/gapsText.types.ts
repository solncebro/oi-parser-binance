import type { CoverageAnalysis } from "./coverageAnalysis.types.js";

interface BuildGapsTextArgs {
  nowMs: number;
  expectedMinuteCount: number;
  coverage: CoverageAnalysis | null;
  databaseErrorText: string | null;
}

interface BuildGapsBodyArgs {
  coverage: CoverageAnalysis;
  expectedMinuteCount: number;
  shownCount: number;
}

interface BuildGapsTitleArgs {
  expectedMinuteCount: number;
}

interface BuildNoGapsLineArgs {
  symbolCount: number;
  expectedMinuteCount: number;
}

export type { BuildGapsBodyArgs, BuildGapsTextArgs, BuildGapsTitleArgs, BuildNoGapsLineArgs };
