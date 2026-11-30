import type { MinuteKlineChange, OiSample } from "../shared/oiParser.types.js";

interface CreateMinuteKlineAggregatorArgs {
  observationGapLimitMs: number;
}

interface SymbolState {
  lastPolledAt: number;
  lastExchangeTime: number;
  lastOpenInterest: number;
  isObservationInterrupted: boolean;
  kline: MinuteKlineChange;
}

interface AcceptedOutcomeArgs {
  sample: OiSample;
  changeList: MinuteKlineChange[];
  filledMinuteCount: number;
  pollGapMs: number | null;
  newMinuteStart: number | null;
}

interface KlineTransition {
  changeList: MinuteKlineChange[];
  filledMinuteCount: number;
}

export type { AcceptedOutcomeArgs, CreateMinuteKlineAggregatorArgs, KlineTransition, SymbolState };
