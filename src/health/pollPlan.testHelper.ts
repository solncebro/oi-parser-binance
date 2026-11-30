import { describePollPlan } from "../polling/pollPlan.js";
import { PollModeEnum } from "../shared/oiParser.types.js";

const ROUND_POLL_PLAN = describePollPlan({
  pollMode: PollModeEnum.Round,
  addressCount: 2,
  symbolCount: 500,
  weightBudgetPerAddress: 2100,
  denseWindowStartMs: 1600,
  denseWindowEndMs: 10_000,
  denseSweepSharePercent: 50,
  sweepEndGuardMs: 2000,
});

const SWEEP_POLL_PLAN = describePollPlan({
  pollMode: PollModeEnum.Sweep,
  addressCount: 2,
  symbolCount: 500,
  weightBudgetPerAddress: 1000,
  denseWindowStartMs: 1600,
  denseWindowEndMs: 10_000,
  denseSweepSharePercent: 50,
  sweepEndGuardMs: 2000,
});

export { ROUND_POLL_PLAN, SWEEP_POLL_PLAN };
