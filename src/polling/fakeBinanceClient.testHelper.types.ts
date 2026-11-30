import type {
  AddressChannelEvents,
  AddressStateChange,
  BinancePublicClient,
  ExchangeResponse,
  OpenInterestReading,
  RequestReport,
} from "../shared/oiParser.types.js";

interface CreateFakeBinanceClientArgs {
  sourceAddress?: string;
}

interface FakeOpenInterestReply {
  (symbol: string): Promise<ExchangeResponse<OpenInterestReading>>;
}

interface PendingRequest {
  symbol: string;
  resolve(response: ExchangeResponse<OpenInterestReading>): void;
}

interface FakeBinanceClient extends BinancePublicClient {
  readonly requestedSymbolList: string[];
  readonly requestTimeList: number[];
  destroyCallCount: number;
  enqueueResponse(response: ExchangeResponse<OpenInterestReading>): void;
  enqueueReply(reply: FakeOpenInterestReply): void;
  enqueueThrow(error: Error): void;
  setResponseDelayMs(delayMs: number): void;
  hangAll(): void;
  releaseAll(response?: ExchangeResponse<OpenInterestReading>): void;
  getPendingCount(): number;
}

interface RecordedChannelEvents extends AddressChannelEvents {
  requestReportList: RequestReport[];
  stateChangeList: AddressStateChange[];
}

export type {
  CreateFakeBinanceClientArgs,
  FakeBinanceClient,
  FakeOpenInterestReply,
  PendingRequest,
  RecordedChannelEvents,
};
