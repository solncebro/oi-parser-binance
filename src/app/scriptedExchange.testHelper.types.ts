import type { BinancePublicClient, ExchangeResponse, OpenInterestReading } from "../shared/oiParser.types.js";

enum ScriptedRequestKindEnum {
  OpenInterest = "openInterest",
  SymbolList = "symbolList",
  ServerTime = "serverTime",
}

interface ScriptedPollStep {
  exchangeTime: number;
  openInterest: number;
}

interface ScriptedRequestRecord {
  sourceAddress: string;
  kind: ScriptedRequestKindEnum;
  symbol: string | null;
  requestedAt: number;
}

interface ScriptedOpenInterestReply {
  response: ExchangeResponse<OpenInterestReading>;
  delayMs: number;
}

interface CreateScriptedExchangeArgs {
  symbolList: string[];
  pollStepListBySymbol: Record<string, ScriptedPollStep[]>;
}

interface ScriptedExchange {
  symbolList: string[];
  symbolListReply: ExchangeResponse<string[]> | null;
  symbolListReplyBySourceAddress: Map<string, ExchangeResponse<string[]>>;
  symbolListGate: Promise<void> | null;
  serverTimeGate: Promise<void> | null;
  responseDelayMs: number;
  inFlightOpenInterestCount: number;
  maxInFlightOpenInterestCount: number;
  serverTimeReplyBySourceAddress: Map<string, ExchangeResponse<number>>;
  openInterestReplyBySourceAddress: Map<string, ExchangeResponse<OpenInterestReading>>;
  openInterestReplyQueueBySourceAddress: Map<string, ScriptedOpenInterestReply[]>;
  rejectedSymbolSet: Set<string>;
  readonly requestRecordList: ScriptedRequestRecord[];
  readonly destroyedAddressList: string[];
  createClient(sourceAddress: string): BinancePublicClient;
  countRequestList(sourceAddress: string | null, kind: ScriptedRequestKindEnum): number;
  countSymbolRequestList(symbol: string): number;
  getPollCount(symbol: string): number;
}

interface BuildPollStepListArgs {
  baseTime: number;
  openInterestList: number[];
  stepMs?: number;
}

export { ScriptedRequestKindEnum };
export type { BuildPollStepListArgs, CreateScriptedExchangeArgs, ScriptedExchange, ScriptedPollStep };
