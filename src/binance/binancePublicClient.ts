import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { BinancePublicClient, ExchangeResponse, OpenInterestReading } from "../shared/oiParser.types.js";
import type {
  BuildResponseArgs,
  CreateBinancePublicClientArgs,
  ExchangeInfoRaw,
  ExchangeInfoSymbolRaw,
  OpenInterestRaw,
  RetryAfterArgs,
  ServerTimeRaw,
  ValueParseResult,
  ValueParser,
} from "./binancePublicClient.types.js";
import { createHttpsTransport } from "./httpsTransport.js";

const OPEN_INTEREST_PATH = "/fapi/v1/openInterest?symbol=";
const EXCHANGE_INFO_PATH = "/fapi/v1/exchangeInfo";
const SERVER_TIME_PATH = "/fapi/v1/time";
const USED_WEIGHT_HEADER = "x-mbx-used-weight-1m";
const RETRY_AFTER_HEADER = "retry-after";
const ERROR_TEXT_MAX_LENGTH = 200;
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_BANNED = 418;
const HTTP_RATE_LIMITED = 429;
const HTTP_CLIENT_ERROR_FROM = 400;
const HTTP_CLIENT_ERROR_BEFORE = 500;
const MALFORMED_BODY_TEXT = "malformed body";
const EMPTY_SYMBOL_LIST_TEXT = "empty symbol list";
const UNKNOWN_FAILURE_TEXT = "transport failure";
const BANNED_UNTIL_PATTERN = /banned until (\d+)/;
const NON_NEGATIVE_INTEGER_PATTERN = /^\d+$/;
const OPEN_INTEREST_PATTERN = /^\d+(\.\d+)?$/;
const MAX_EXCHANGE_TIME_AHEAD_MS = 60_000;
const INVALID_SYMBOL_NAME_TEXT = "invalid symbol name";
const TRADING_CONTRACT_TYPE = "PERPETUAL";
const TRADING_STATUS = "TRADING";
const TRADING_QUOTE_ASSET = "USDT";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOpenInterestRaw(value: unknown): value is OpenInterestRaw {
  return (
    isRecord(value) &&
    typeof value.symbol === "string" &&
    typeof value.openInterest === "string" &&
    typeof value.time === "number"
  );
}

function isExchangeInfoRaw(value: unknown): value is ExchangeInfoRaw {
  return isRecord(value) && Array.isArray(value.symbols);
}

function isExchangeInfoSymbolRaw(value: unknown): value is ExchangeInfoSymbolRaw {
  return (
    isRecord(value) &&
    typeof value.symbol === "string" &&
    typeof value.contractType === "string" &&
    typeof value.status === "string" &&
    typeof value.quoteAsset === "string"
  );
}

function isServerTimeRaw(value: unknown): value is ServerTimeRaw {
  return isRecord(value) && typeof value.serverTime === "number";
}

function parseBodyJson(bodyText: string): unknown {
  try {
    return JSON.parse(bodyText) as unknown;
  } catch {
    return null;
  }
}

function readHeaderInteger(headerByName: Record<string, string>, headerName: string): number | null {
  const headerText = headerByName[headerName];

  if (headerText === undefined || !NON_NEGATIVE_INTEGER_PATTERN.test(headerText)) {
    return null;
  }

  return Number(headerText);
}

function readErrorCode(bodyValue: unknown): number | null {
  if (!isRecord(bodyValue) || typeof bodyValue.code !== "number") {
    return null;
  }

  return bodyValue.code;
}

function readFullErrorText(bodyValue: unknown): string | null {
  if (!isRecord(bodyValue) || typeof bodyValue.msg !== "string") {
    return null;
  }

  return bodyValue.msg;
}

function calculateBannedUntilMs(args: RetryAfterArgs): number | null {
  if (args.fullErrorText === null) {
    return null;
  }

  const bannedUntilMatch = BANNED_UNTIL_PATTERN.exec(args.fullErrorText);

  if (bannedUntilMatch?.[1] === undefined) {
    return null;
  }

  const remainingMs = Number(bannedUntilMatch[1]) - args.receivedAt;

  return remainingMs > 0 ? remainingMs : null;
}

function calculateRetryAfterMs(args: RetryAfterArgs): number | null {
  const retryAfterSeconds = readHeaderInteger(args.headerByName, RETRY_AFTER_HEADER);
  const headerMs = retryAfterSeconds === null ? null : retryAfterSeconds * 1000;

  if (args.statusCode !== HTTP_BANNED) {
    return headerMs;
  }

  const candidateList = [headerMs, calculateBannedUntilMs(args)].filter(
    (candidate): candidate is number => candidate !== null,
  );

  return candidateList.length === 0 ? null : Math.max(...candidateList);
}

function resolveRejectionOutcome(statusCode: number): ExchangeOutcomeEnum {
  if (statusCode === HTTP_RATE_LIMITED) {
    return ExchangeOutcomeEnum.RateLimited;
  }

  if (statusCode === HTTP_BANNED) {
    return ExchangeOutcomeEnum.Banned;
  }

  if (statusCode === HTTP_FORBIDDEN) {
    return ExchangeOutcomeEnum.Forbidden;
  }

  if (statusCode >= HTTP_CLIENT_ERROR_FROM && statusCode < HTTP_CLIENT_ERROR_BEFORE) {
    return ExchangeOutcomeEnum.Rejected;
  }

  return ExchangeOutcomeEnum.Failed;
}

function buildResponse<Value>(args: BuildResponseArgs<Value>): ExchangeResponse<Value> {
  const { transportResult, parseValue } = args;
  const { response, sentAt, receivedAt } = transportResult;

  if (response === null) {
    return {
      outcome: ExchangeOutcomeEnum.Failed,
      value: null,
      httpStatus: null,
      usedWeight: null,
      retryAfterMs: null,
      errorCode: null,
      errorText: transportResult.failureText ?? UNKNOWN_FAILURE_TEXT,
      sentAt,
      receivedAt,
    };
  }

  const bodyValue = parseBodyJson(response.bodyText);
  const fullErrorText = readFullErrorText(bodyValue);
  const commonFields = {
    httpStatus: response.statusCode,
    usedWeight: readHeaderInteger(response.headerByName, USED_WEIGHT_HEADER),
    retryAfterMs: calculateRetryAfterMs({
      statusCode: response.statusCode,
      headerByName: response.headerByName,
      fullErrorText,
      receivedAt,
    }),
    errorCode: readErrorCode(bodyValue),
    sentAt,
    receivedAt,
  };
  const errorText = fullErrorText === null ? null : fullErrorText.slice(0, ERROR_TEXT_MAX_LENGTH);

  if (response.statusCode !== HTTP_OK) {
    return {
      ...commonFields,
      outcome: resolveRejectionOutcome(response.statusCode),
      value: null,
      errorText,
    };
  }

  const parsed = parseValue(bodyValue, receivedAt);

  if (parsed.value === null) {
    return {
      ...commonFields,
      outcome: ExchangeOutcomeEnum.Failed,
      value: null,
      errorText: parsed.errorText ?? MALFORMED_BODY_TEXT,
    };
  }

  return { ...commonFields, outcome: ExchangeOutcomeEnum.Ok, value: parsed.value, errorText };
}

function createMalformedResult<Value>(): ValueParseResult<Value> {
  return { value: null, errorText: MALFORMED_BODY_TEXT };
}

function createOpenInterestParser(symbol: string): ValueParser<OpenInterestReading> {
  return (bodyValue: unknown, receivedAt: number): ValueParseResult<OpenInterestReading> => {
    if (!isOpenInterestRaw(bodyValue) || bodyValue.symbol !== symbol) {
      return createMalformedResult();
    }

    if (!OPEN_INTEREST_PATTERN.test(bodyValue.openInterest)) {
      return createMalformedResult();
    }

    const openInterest = Number(bodyValue.openInterest);

    if (!Number.isFinite(openInterest)) {
      return createMalformedResult();
    }

    if (
      !Number.isInteger(bodyValue.time) ||
      bodyValue.time <= 0 ||
      bodyValue.time > receivedAt + MAX_EXCHANGE_TIME_AHEAD_MS
    ) {
      return createMalformedResult();
    }

    return { value: { symbol, openInterest, exchangeTime: bodyValue.time }, errorText: null };
  };
}

function parseTradingSymbolList(bodyValue: unknown): ValueParseResult<string[]> {
  if (!isExchangeInfoRaw(bodyValue)) {
    return createMalformedResult();
  }

  const symbolList = bodyValue.symbols
    .filter(isExchangeInfoSymbolRaw)
    .filter(
      (symbolItem) =>
        symbolItem.contractType === TRADING_CONTRACT_TYPE &&
        symbolItem.status === TRADING_STATUS &&
        symbolItem.quoteAsset === TRADING_QUOTE_ASSET,
    )
    .map((symbolItem) => symbolItem.symbol);

  if (symbolList.length === 0) {
    return { value: null, errorText: EMPTY_SYMBOL_LIST_TEXT };
  }

  return { value: symbolList, errorText: null };
}

function parseServerTime(bodyValue: unknown): ValueParseResult<number> {
  if (!isServerTimeRaw(bodyValue) || !Number.isInteger(bodyValue.serverTime) || bodyValue.serverTime <= 0) {
    return createMalformedResult();
  }

  return { value: bodyValue.serverTime, errorText: null };
}

function encodeSymbol(symbol: string): string | null {
  try {
    return encodeURIComponent(symbol);
  } catch {
    return null;
  }
}

function createInvalidSymbolResponse(): ExchangeResponse<OpenInterestReading> {
  const now = Date.now();

  return {
    outcome: ExchangeOutcomeEnum.Failed,
    value: null,
    httpStatus: null,
    usedWeight: null,
    retryAfterMs: null,
    errorCode: null,
    errorText: INVALID_SYMBOL_NAME_TEXT,
    sentAt: now,
    receivedAt: now,
  };
}

function createBinancePublicClient(args: CreateBinancePublicClientArgs): BinancePublicClient {
  const { sourceAddress, requestTimeoutMs } = args;
  const transport = args.transport ?? createHttpsTransport({ sourceAddress, requestTimeoutMs });

  return {
    sourceAddress,
    async fetchOpenInterest(symbol: string): Promise<ExchangeResponse<OpenInterestReading>> {
      const encodedSymbol = encodeSymbol(symbol);

      if (encodedSymbol === null) {
        return createInvalidSymbolResponse();
      }

      const transportResult = await transport.get(`${OPEN_INTEREST_PATH}${encodedSymbol}`);

      return buildResponse({ transportResult, parseValue: createOpenInterestParser(symbol) });
    },
    async fetchTradingSymbolList(): Promise<ExchangeResponse<string[]>> {
      const transportResult = await transport.get(EXCHANGE_INFO_PATH);

      return buildResponse({ transportResult, parseValue: parseTradingSymbolList });
    },
    async fetchServerTime(): Promise<ExchangeResponse<number>> {
      const transportResult = await transport.get(SERVER_TIME_PATH);

      return buildResponse({ transportResult, parseValue: parseServerTime });
    },
    destroy(): void {
      transport.destroy();
    },
  };
}

export { createBinancePublicClient };
