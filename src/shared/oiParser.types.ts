enum ExchangeOutcomeEnum {
  Ok = "ok",
  RateLimited = "rateLimited",
  Banned = "banned",
  Forbidden = "forbidden",
  Rejected = "rejected",
  Failed = "failed",
}

enum PollModeEnum {
  Sweep = "sweep",
  Round = "round",
}

enum SweepResultEnum {
  Completed = "completed",
  SkippedByPause = "skippedByPause",
}

enum AlertDecisionEnum {
  Sent = "sent",
  Suppressed = "suppressed",
}

enum AddressPauseReasonEnum {
  WeightThreshold = "weightThreshold",
  RateLimited = "rateLimited",
  Banned = "banned",
  Forbidden = "forbidden",
  FailureBackoff = "failureBackoff",
  MissingOnInterface = "missingOnInterface",
}

interface ExchangeResponse<Value> {
  outcome: ExchangeOutcomeEnum;
  value: Value | null;
  httpStatus: number | null;
  usedWeight: number | null;
  retryAfterMs: number | null;
  errorCode: number | null;
  errorText: string | null;
  sentAt: number;
  receivedAt: number;
}

interface OpenInterestReading {
  symbol: string;
  openInterest: number;
  exchangeTime: number;
}

interface BinancePublicClient {
  readonly sourceAddress: string;
  fetchOpenInterest(symbol: string): Promise<ExchangeResponse<OpenInterestReading>>;
  fetchTradingSymbolList(): Promise<ExchangeResponse<string[]>>;
  fetchServerTime(): Promise<ExchangeResponse<number>>;
  destroy(): void;
}

interface ExchangeRequest<Value> {
  (client: BinancePublicClient): Promise<ExchangeResponse<Value>>;
}

interface OiSample {
  symbol: string;
  openInterest: number;
  exchangeTime: number;
  receivedAt: number;
  sourceAddress: string;
}

interface MinuteKlineChange {
  symbol: string;
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  isCreationAllowed: boolean;
}

interface SampleOutcome {
  isNewValue: boolean;
  isValueChangedWithSameTime: boolean;
  changeList: MinuteKlineChange[];
  filledMinuteCount: number;
  pollGapMs: number | null;
  valueAgeMs: number | null;
  minuteLatenessMs: number | null;
  newMinuteValueAgeMs: number | null;
}

interface MinuteKlineAggregator {
  applySample(sample: OiSample): SampleOutcome;
  forgetSymbol(symbol: string): void;
}

interface KlineChangeBuffer {
  addChangeList(changeList: MinuteKlineChange[]): void;
  takeAll(): MinuteKlineChange[];
  restoreChangeList(changeList: MinuteKlineChange[]): void;
  getPendingCount(): number;
}

interface KlineWriteResult {
  upsertRowCount: number;
  updateOnlyRowCount: number;
  durationMs: number;
}

interface KlineWriter {
  verifySchema(): Promise<void>;
  writeChangeList(changeList: MinuteKlineChange[]): Promise<KlineWriteResult>;
  close(): Promise<void>;
}

interface AddressStateChange {
  sourceAddress: string;
  reason: AddressPauseReasonEnum;
  pausedUntil: number | null;
  isResumed: boolean;
  detail: string | null;
}

interface RequestReport {
  sourceAddress: string;
  outcome: ExchangeOutcomeEnum;
  httpStatus: number | null;
  usedWeight: number | null;
  durationMs: number;
}

interface AddressChannelEvents {
  onRequestFinished(report: RequestReport): void;
  onAddressStateChanged(change: AddressStateChange): void;
}

interface AddressChannel {
  readonly sourceAddress: string;
  isSendAllowed(): boolean;
  getPausedUntil(): number | null;
  send<Value>(request: ExchangeRequest<Value>): Promise<ExchangeResponse<Value> | null>;
}

interface Alert {
  key: string;
  text: string;
  minRepeatIntervalMs: number;
  isRoutine?: boolean;
  occurredAtMs?: number;
}

interface AlertDeliveredHandler {
  (): void;
}

interface AlertSender {
  sendAlert(alert: Alert, onDelivered?: AlertDeliveredHandler): AlertDecisionEnum;
  resetKey(key: string): void;
}

export { AddressPauseReasonEnum, AlertDecisionEnum, ExchangeOutcomeEnum, PollModeEnum, SweepResultEnum };
export type {
  AddressChannel,
  AddressChannelEvents,
  AddressStateChange,
  Alert,
  AlertDeliveredHandler,
  AlertSender,
  BinancePublicClient,
  ExchangeRequest,
  ExchangeResponse,
  KlineChangeBuffer,
  KlineWriteResult,
  KlineWriter,
  MinuteKlineAggregator,
  MinuteKlineChange,
  OiSample,
  OpenInterestReading,
  RequestReport,
  SampleOutcome,
};
