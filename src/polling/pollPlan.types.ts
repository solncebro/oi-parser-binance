import type { PollModeEnum } from "../shared/oiParser.types.js";

interface DescribePollPlanArgs {
  pollMode: PollModeEnum;
  addressCount: number;
  symbolCount: number;
  weightBudgetPerAddress: number;
  denseWindowStartMs: number;
  denseWindowEndMs: number;
  denseSweepSharePercent: number;
  sweepEndGuardMs: number;
}

interface DenseWindowPlan {
  startMs: number;
  endMs: number;
  sharePercent: number;
}

interface PollPlan {
  pollMode: PollModeEnum;
  addressCount: number;
  symbolCount: number;
  weightBudgetPerAddress: number;
  sweepsPerAddress: number | null;
  denseWindow: DenseWindowPlan | null;
  endGuardMs: number | null;
  sweepMomentList: string[];
  unavailableDetail: string | null;
}

export type { DenseWindowPlan, DescribePollPlanArgs, PollPlan };
