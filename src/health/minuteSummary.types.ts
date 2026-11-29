import type { KlineWriteResult, RequestReport, SampleOutcome } from "../shared/oiParser.types.js";

interface SummaryContext {
  symbolCount: number;
  pendingRowCount: number;
  activeAddressCount: number;
  pausedAddressList: string[];
}

interface DurationSummary {
  medianMs: number | null;
  p95Ms: number | null;
}

interface RequestSummary {
  count: number;
  countByOutcome: Record<string, number>;
  countByAddress: Record<string, number>;
  maxUsedWeightByAddress: Record<string, number>;
  duration: DurationSummary;
}

interface SampleSummary {
  newValueCount: number;
  unchangedCount: number;
  valueChangedWithSameTimeCount: number;
  klineChangeCount: number;
  filledMinuteCount: number;
  maxPollGapMs: number | null;
  pollGapP99Ms: number | null;
  valueAge: DurationSummary;
  minuteLateness: DurationSummary;
}

interface WriteSummary {
  count: number;
  failureCount: number;
  upsertRowCount: number;
  updateOnlyRowCount: number;
  durationMaxMs: number | null;
  durationP95Ms: number | null;
}

interface MinuteSummarySnapshot {
  request: RequestSummary;
  sample: SampleSummary;
  write: WriteSummary;
  context: SummaryContext;
}

interface MinuteSummary {
  recordRequest(report: RequestReport): void;
  recordSampleOutcome(outcome: SampleOutcome): void;
  recordWrite(result: KlineWriteResult): void;
  recordWriteFailure(): void;
  takeSnapshot(context: SummaryContext): MinuteSummarySnapshot;
}

export type { DurationSummary, MinuteSummary, MinuteSummarySnapshot, SummaryContext };
