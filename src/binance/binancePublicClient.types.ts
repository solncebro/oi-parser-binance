import type { HttpsTransport, TransportResult } from "./httpsTransport.types.js";

interface CreateBinancePublicClientArgs {
  sourceAddress: string;
  requestTimeoutMs: number;
  transport?: HttpsTransport;
}

interface OpenInterestRaw {
  symbol: string;
  openInterest: string;
  time: number;
}

interface ExchangeInfoSymbolRaw {
  symbol: string;
  contractType: string;
  status: string;
  quoteAsset: string;
}

interface ExchangeInfoRaw {
  symbols: unknown[];
}

interface ServerTimeRaw {
  serverTime: number;
}

interface ValueParseResult<Value> {
  value: Value | null;
  errorText: string | null;
}

interface ValueParser<Value> {
  (bodyValue: unknown, receivedAt: number): ValueParseResult<Value>;
}

interface BuildResponseArgs<Value> {
  transportResult: TransportResult;
  parseValue: ValueParser<Value>;
}

interface RetryAfterArgs {
  statusCode: number;
  headerByName: Record<string, string>;
  fullErrorText: string | null;
  receivedAt: number;
}

export type {
  BuildResponseArgs,
  CreateBinancePublicClientArgs,
  ExchangeInfoRaw,
  ExchangeInfoSymbolRaw,
  OpenInterestRaw,
  RetryAfterArgs,
  ServerTimeRaw,
  ValueParser,
  ValueParseResult,
};
