import { describe, expect, it } from "vitest";

import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { ExchangeRequest } from "../shared/oiParser.types.js";
import { createBinancePublicClient } from "./binancePublicClient.js";
import {
  TEST_RECEIVED_AT,
  TEST_SENT_AT,
  createFailureResult,
  createFakeTransport,
  createFixtureResult,
  createResponseResult,
  loadExchangeInfoFixtureBody,
} from "./binancePublicClient.testHelper.js";
import type { CreateBannedResultArgs } from "./binancePublicClient.testHelper.types.js";
import type { TransportResult } from "./httpsTransport.types.js";

const SOURCE_ADDRESS = "198.51.100.1";
const REQUEST_TIMEOUT_MS = 1000;
const NON_ASCII_PATTERN = /[^\x20-\x7E]/;
const EXPECTED_TRADING_SYMBOL_LIST = [
  "BTCUSDT",
  "ETHUSDT",
  "币安人生USDT",
  "我踏马来了USDT",
  "龙虾USDT",
  "牛来USDT",
  "哈基米USDT",
];

const fetchBtcOpenInterest: ExchangeRequest<unknown> = (client) => client.fetchOpenInterest("BTCUSDT");
const fetchNoSuchCoinOpenInterest: ExchangeRequest<unknown> = (client) => client.fetchOpenInterest("NOSUCHCOINUSDT");
const fetchServerTime: ExchangeRequest<unknown> = (client) => client.fetchServerTime();
const fetchTradingSymbolList: ExchangeRequest<unknown> = (client) => client.fetchTradingSymbolList();

function createClientWithResult(result: TransportResult) {
  const transport = createFakeTransport(result);
  const client = createBinancePublicClient({
    sourceAddress: SOURCE_ADDRESS,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    transport,
  });

  return { client, transport };
}

function createBannedResult(args: CreateBannedResultArgs): TransportResult {
  const message =
    args.bannedUntil === null
      ? "Way too many requests."
      : `Way too many requests; IP(203.0.113.7) banned until ${String(args.bannedUntil)}.`;

  return createResponseResult({
    statusCode: 418,
    headerByName: args.retryAfterHeader === null ? {} : { "retry-after": args.retryAfterHeader },
    bodyText: JSON.stringify({ code: -1003, msg: message }),
  });
}

function createOpenInterestBody(overrideByName: Record<string, unknown>): string {
  return JSON.stringify({ symbol: "BTCUSDT", openInterest: "100.5", time: 1_795_852_233_483, ...overrideByName });
}

describe("createBinancePublicClient: fixtures", () => {
  it("exposes the source address", () => {
    const { client } = createClientWithResult(createFailureResult("timeout"));

    expect(client.sourceAddress).toBe(SOURCE_ADDRESS);
  });

  it.each([
    {
      fileName: "openInterestOk.json",
      request: fetchBtcOpenInterest,
      expected: {
        outcome: ExchangeOutcomeEnum.Ok,
        value: { symbol: "BTCUSDT", openInterest: 99204.572, exchangeTime: 1795852233483 },
        httpStatus: 200,
        usedWeight: 1,
        errorCode: null,
        errorText: null,
        retryAfterMs: null,
      },
    },
    {
      fileName: "openInterestInvalidSymbol.json",
      request: fetchNoSuchCoinOpenInterest,
      expected: {
        outcome: ExchangeOutcomeEnum.Rejected,
        value: null,
        httpStatus: 400,
        usedWeight: 2,
        errorCode: -1121,
        errorText: "Invalid symbol.",
        retryAfterMs: null,
      },
    },
    {
      fileName: "serverTimeOk.json",
      request: fetchServerTime,
      expected: {
        outcome: ExchangeOutcomeEnum.Ok,
        value: 1795852239663,
        httpStatus: 200,
        usedWeight: 3,
        errorCode: null,
        errorText: null,
        retryAfterMs: null,
      },
    },
    {
      fileName: "exchangeInfoTrimmed.json",
      request: fetchTradingSymbolList,
      expected: {
        outcome: ExchangeOutcomeEnum.Ok,
        value: EXPECTED_TRADING_SYMBOL_LIST,
        httpStatus: 200,
        usedWeight: 4,
        errorCode: null,
        errorText: null,
        retryAfterMs: null,
      },
    },
    {
      fileName: "rateLimitedDocumented.json",
      request: fetchServerTime,
      expected: {
        outcome: ExchangeOutcomeEnum.RateLimited,
        value: null,
        httpStatus: 429,
        usedWeight: null,
        errorCode: -1003,
        errorText:
          "Too many requests; current limit of IP(203.0.113.7) is 2400 requests per minute. Please use the websocket for live updates to avoid polling the API.",
        retryAfterMs: 17_000,
      },
    },
    {
      fileName: "bannedDocumented.json",
      request: fetchServerTime,
      expected: {
        outcome: ExchangeOutcomeEnum.Banned,
        value: null,
        httpStatus: 418,
        usedWeight: null,
        errorCode: -1003,
        errorText:
          "Way too many requests; IP(203.0.113.7) banned until 1795850400000. Please use the websocket for live updates to avoid bans.",
        retryAfterMs: 120_000,
      },
    },
    {
      fileName: "forbiddenDocumented.json",
      request: fetchServerTime,
      expected: {
        outcome: ExchangeOutcomeEnum.Forbidden,
        value: null,
        httpStatus: 403,
        usedWeight: null,
        errorCode: null,
        errorText: null,
        retryAfterMs: null,
      },
    },
  ])("maps $fileName", async ({ fileName, request, expected }) => {
    const { client } = createClientWithResult(createFixtureResult(fileName));

    const response = await request(client);

    expect(response).toEqual({ ...expected, sentAt: TEST_SENT_AT, receivedAt: TEST_RECEIVED_AT });
  });
});

describe("createBinancePublicClient: request paths", () => {
  it("requests the documented paths", async () => {
    const { client, transport } = createClientWithResult(createFixtureResult("serverTimeOk.json"));

    await client.fetchServerTime();
    await client.fetchTradingSymbolList();
    await client.fetchOpenInterest("BTCUSDT");

    expect(transport.pathList).toEqual([
      "/fapi/v1/time",
      "/fapi/v1/exchangeInfo",
      "/fapi/v1/openInterest?symbol=BTCUSDT",
    ]);
  });

  const nonAsciiSymbolList = loadExchangeInfoFixtureBody()
    .symbols.map((symbolItem) => symbolItem.symbol)
    .filter((symbol) => NON_ASCII_PATTERN.test(symbol));

  it("finds non-ASCII symbols in the trimmed exchange info", () => {
    expect(nonAsciiSymbolList.length).toBeGreaterThan(0);
  });

  it.each(nonAsciiSymbolList)("percent-encodes the symbol %s", async (symbol) => {
    const { client, transport } = createClientWithResult(
      createResponseResult({ statusCode: 200, bodyText: createOpenInterestBody({ symbol }) }),
    );

    const response = await client.fetchOpenInterest(symbol);

    expect(transport.pathList).toEqual([`/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`]);
    expect(NON_ASCII_PATTERN.test(transport.pathList[0] ?? "")).toBe(false);
    expect(response.outcome).toBe(ExchangeOutcomeEnum.Ok);
    expect(response.value?.symbol).toBe(symbol);
  });
});

describe("createBinancePublicClient: retryAfterMs", () => {
  it("converts the retry-after header from seconds", async () => {
    const { client } = createClientWithResult(
      createResponseResult({ statusCode: 429, headerByName: { "retry-after": "5" }, bodyText: "{}" }),
    );

    const response = await client.fetchServerTime();

    expect(response.retryAfterMs).toBe(5000);
  });

  it("is null when the header is missing", async () => {
    const { client } = createClientWithResult(createResponseResult({ statusCode: 429, bodyText: "{}" }));

    const response = await client.fetchServerTime();

    expect(response.retryAfterMs).toBeNull();
  });

  it("is null when the header is not a number", async () => {
    const { client } = createClientWithResult(
      createResponseResult({ statusCode: 429, headerByName: { "retry-after": "soon" }, bodyText: "{}" }),
    );

    const response = await client.fetchServerTime();

    expect(response.retryAfterMs).toBeNull();
  });

  it("reads the ban end from the text of a 418 without the header, counted from receivedAt", async () => {
    const bannedUntil = TEST_RECEIVED_AT + 45_000;
    const { client } = createClientWithResult(
      createResponseResult({
        statusCode: 418,
        bodyText: JSON.stringify({
          code: -1003,
          msg: `Way too many requests; IP(203.0.113.7) banned until ${String(bannedUntil)}.`,
        }),
      }),
    );

    const response = await client.fetchServerTime();

    expect(response.outcome).toBe(ExchangeOutcomeEnum.Banned);
    expect(response.retryAfterMs).toBe(45_000);
  });

  it("takes the header of a 418 when it is longer than the ban end in the text", async () => {
    const { client } = createClientWithResult(
      createBannedResult({ retryAfterHeader: "300", bannedUntil: TEST_RECEIVED_AT + 120_000 }),
    );

    const response = await client.fetchServerTime();

    expect(response.retryAfterMs).toBe(300_000);
  });

  it("takes the ban end in the text of a 418 when it is longer than the header", async () => {
    const { client } = createClientWithResult(
      createBannedResult({ retryAfterHeader: "0", bannedUntil: TEST_RECEIVED_AT + 120_000 }),
    );

    const response = await client.fetchServerTime();

    expect(response.retryAfterMs).toBe(120_000);
  });

  it("takes only the header of a 418 when the text has no ban end", async () => {
    const { client } = createClientWithResult(createFixtureResult("bannedDocumented.json"));

    const response = await client.fetchServerTime();

    expect(response.retryAfterMs).toBe(120_000);
  });

  it("is zero for a 418 with a zero header and no ban end in the text", async () => {
    const { client } = createClientWithResult(createBannedResult({ retryAfterHeader: "0", bannedUntil: null }));

    const response = await client.fetchServerTime();

    expect(response.retryAfterMs).toBe(0);
  });

  it.each([TEST_RECEIVED_AT - 1000, TEST_RECEIVED_AT])(
    "is null when the ban end %s is not in the future",
    async (bannedUntil) => {
      const { client } = createClientWithResult(
        createResponseResult({
          statusCode: 418,
          bodyText: JSON.stringify({ code: -1003, msg: `IP(203.0.113.7) banned until ${String(bannedUntil)}.` }),
        }),
      );

      const response = await client.fetchServerTime();

      expect(response.retryAfterMs).toBeNull();
    },
  );

  it("does not read the ban end from the text of other codes", async () => {
    const { client } = createClientWithResult(
      createResponseResult({
        statusCode: 429,
        bodyText: JSON.stringify({ code: -1003, msg: `banned until ${String(TEST_RECEIVED_AT + 45_000)}` }),
      }),
    );

    const response = await client.fetchServerTime();

    expect(response.retryAfterMs).toBeNull();
  });
});

describe("createBinancePublicClient: malformed bodies of a 200 answer", () => {
  it.each([
    ["not JSON", "not json"],
    ["a missing field", JSON.stringify({ symbol: "BTCUSDT", time: 1_795_852_233_483 })],
    ["openInterest that is not a number", createOpenInterestBody({ openInterest: "abc" })],
    ["openInterest that is a JSON number", createOpenInterestBody({ openInterest: 100.5 })],
    ["a negative openInterest", createOpenInterestBody({ openInterest: "-1" })],
    ["an empty openInterest", createOpenInterestBody({ openInterest: "" })],
    ["a blank openInterest", createOpenInterestBody({ openInterest: " " })],
    ["a hexadecimal openInterest", createOpenInterestBody({ openInterest: "0x10" })],
    ["an exponent openInterest", createOpenInterestBody({ openInterest: "1e3" })],
    ["a negative zero openInterest", createOpenInterestBody({ openInterest: "-0" })],
    ["an openInterest with a trailing dot", createOpenInterestBody({ openInterest: "1." })],
    ["an openInterest without the integer part", createOpenInterestBody({ openInterest: ".5" })],
    ["an openInterest with a trailing space", createOpenInterestBody({ openInterest: "12 " })],
    ["a time after the allowed limit", createOpenInterestBody({ time: TEST_RECEIVED_AT + 60_001 })],
    ["an infinite openInterest", createOpenInterestBody({ openInterest: "Infinity" })],
    ["an openInterest of four hundred nines", createOpenInterestBody({ openInterest: "9".repeat(400) })],
    ["another symbol", createOpenInterestBody({ symbol: "ETHUSDT" })],
    ["a fractional time", createOpenInterestBody({ time: 1_795_852_233_483.5 })],
    ["a zero time", createOpenInterestBody({ time: 0 })],
  ])("fails open interest with %s", async (_label, bodyText) => {
    const { client } = createClientWithResult(createResponseResult({ statusCode: 200, bodyText }));

    const response = await client.fetchOpenInterest("BTCUSDT");

    expect(response.outcome).toBe(ExchangeOutcomeEnum.Failed);
    expect(response.value).toBeNull();
    expect(response.httpStatus).toBe(200);
    expect(response.errorText).toBe("malformed body");
  });

  it.each([
    ["0", 0],
    ["0.000", 0],
    ["99074.583", 99074.583],
  ])("accepts the openInterest %s", async (openInterestText, expectedValue) => {
    const { client } = createClientWithResult(
      createResponseResult({ statusCode: 200, bodyText: createOpenInterestBody({ openInterest: openInterestText }) }),
    );

    const response = await client.fetchOpenInterest("BTCUSDT");

    expect(response.outcome).toBe(ExchangeOutcomeEnum.Ok);
    expect(response.value?.openInterest).toBe(expectedValue);
  });

  it.each([
    ["exactly at the limit", TEST_RECEIVED_AT + 60_000],
    ["in the past", TEST_RECEIVED_AT - 3_600_000],
  ])("accepts a time %s", async (_label, time) => {
    const { client } = createClientWithResult(
      createResponseResult({ statusCode: 200, bodyText: createOpenInterestBody({ time }) }),
    );

    const response = await client.fetchOpenInterest("BTCUSDT");

    expect(response.outcome).toBe(ExchangeOutcomeEnum.Ok);
    expect(response.value?.exchangeTime).toBe(time);
  });

  it.each([
    ["a zero value", JSON.stringify({ serverTime: 0 })],
    ["a fractional value", JSON.stringify({ serverTime: 1.5 })],
    ["a string value", JSON.stringify({ serverTime: "1795852239663" })],
    ["a missing field", JSON.stringify({})],
    ["not JSON", "<html></html>"],
  ])("fails server time with %s", async (_label, bodyText) => {
    const { client } = createClientWithResult(createResponseResult({ statusCode: 200, bodyText }));

    const response = await client.fetchServerTime();

    expect(response.outcome).toBe(ExchangeOutcomeEnum.Failed);
    expect(response.errorText).toBe("malformed body");
  });
});

describe("createBinancePublicClient: symbol list", () => {
  it("selects perpetual trading USDT symbols in the order of the answer", async () => {
    const { client } = createClientWithResult(createFixtureResult("exchangeInfoTrimmed.json"));

    const response = await client.fetchTradingSymbolList();

    expect(response.value).toEqual(EXPECTED_TRADING_SYMBOL_LIST);
  });

  it("rejects each unmet condition", async () => {
    const symbolList = [
      { symbol: "A", contractType: "PERPETUAL", status: "TRADING", quoteAsset: "USDT" },
      { symbol: "B", contractType: "CURRENT_QUARTER", status: "TRADING", quoteAsset: "USDT" },
      { symbol: "C", contractType: "PERPETUAL", status: "SETTLING", quoteAsset: "USDT" },
      { symbol: "D", contractType: "PERPETUAL", status: "TRADING", quoteAsset: "USDC" },
      { symbol: "E", contractType: "TRADIFI_PERPETUAL", status: "TRADING", quoteAsset: "USDT" },
    ];
    const { client } = createClientWithResult(
      createResponseResult({ statusCode: 200, bodyText: JSON.stringify({ symbols: symbolList }) }),
    );

    const response = await client.fetchTradingSymbolList();

    expect(response.value).toEqual(["A"]);
  });

  it.each([
    ["symbols is not an array", JSON.stringify({ symbols: "BTCUSDT" })],
    ["symbols is missing", JSON.stringify({})],
    ["the body is not JSON", "nope"],
  ])("fails as malformed when %s", async (_label, bodyText) => {
    const { client } = createClientWithResult(createResponseResult({ statusCode: 200, bodyText }));

    const response = await client.fetchTradingSymbolList();

    expect(response.outcome).toBe(ExchangeOutcomeEnum.Failed);
    expect(response.errorText).toBe("malformed body");
  });

  it.each([
    ["symbols is an empty array", JSON.stringify({ symbols: [] })],
    [
      "no symbol matches",
      JSON.stringify({
        symbols: [{ symbol: "C", contractType: "PERPETUAL", status: "SETTLING", quoteAsset: "USDT" }],
      }),
    ],
  ])("fails as empty when %s", async (_label, bodyText) => {
    const { client } = createClientWithResult(createResponseResult({ statusCode: 200, bodyText }));

    const response = await client.fetchTradingSymbolList();

    expect(response.outcome).toBe(ExchangeOutcomeEnum.Failed);
    expect(response.value).toBeNull();
    expect(response.errorText).toBe("empty symbol list");
  });
});

describe("createBinancePublicClient: failures and statuses", () => {
  it("maps a transport failure to Failed without a status", async () => {
    const { client } = createClientWithResult(createFailureResult("connect EADDRNOTAVAIL 192.0.2.1"));

    const response = await client.fetchServerTime();

    expect(response).toEqual({
      outcome: ExchangeOutcomeEnum.Failed,
      value: null,
      httpStatus: null,
      usedWeight: null,
      retryAfterMs: null,
      errorCode: null,
      errorText: "connect EADDRNOTAVAIL 192.0.2.1",
      sentAt: TEST_SENT_AT,
      receivedAt: TEST_RECEIVED_AT,
    });
  });

  it.each([500, 503])("maps the server status %s to Failed with the status", async (statusCode) => {
    const { client } = createClientWithResult(
      createResponseResult({
        statusCode,
        headerByName: { "x-mbx-used-weight-1m": "7" },
        bodyText: JSON.stringify({ code: -1000, msg: "An unknown error occurred." }),
      }),
    );

    const response = await client.fetchServerTime();

    expect(response.outcome).toBe(ExchangeOutcomeEnum.Failed);
    expect(response.httpStatus).toBe(statusCode);
    expect(response.usedWeight).toBe(7);
    expect(response.errorCode).toBe(-1000);
    expect(response.value).toBeNull();
  });

  it("maps another 4xx status to Rejected", async () => {
    const { client } = createClientWithResult(createResponseResult({ statusCode: 404, bodyText: "" }));

    const response = await client.fetchServerTime();

    expect(response.outcome).toBe(ExchangeOutcomeEnum.Rejected);
    expect(response.httpStatus).toBe(404);
  });

  it("maps a non-200 success status to Failed", async () => {
    const { client } = createClientWithResult(createResponseResult({ statusCode: 204, bodyText: "" }));

    const response = await client.fetchServerTime();

    expect(response.outcome).toBe(ExchangeOutcomeEnum.Failed);
    expect(response.httpStatus).toBe(204);
  });

  it("cuts the error text to 200 characters", async () => {
    const { client } = createClientWithResult(
      createResponseResult({ statusCode: 400, bodyText: JSON.stringify({ code: -1100, msg: "x".repeat(300) }) }),
    );

    const response = await client.fetchServerTime();

    expect(response.errorText).toBe("x".repeat(200));
  });

  it("ignores an error code that is not a number", async () => {
    const { client } = createClientWithResult(
      createResponseResult({ statusCode: 400, bodyText: JSON.stringify({ code: "-1121", msg: 5 }) }),
    );

    const response = await client.fetchServerTime();

    expect(response.errorCode).toBeNull();
    expect(response.errorText).toBeNull();
  });
});

describe("createBinancePublicClient: usedWeight", () => {
  it.each([
    ["a number", { "x-mbx-used-weight-1m": "1234" }, 1234],
    ["missing", {}, null],
    ["garbage", { "x-mbx-used-weight-1m": "abc" }, null],
    ["a fraction", { "x-mbx-used-weight-1m": "12.5" }, null],
    ["empty", { "x-mbx-used-weight-1m": "" }, null],
  ])("reads the header when it is %s", async (_label, headerByName, expectedWeight) => {
    const { client } = createClientWithResult(
      createResponseResult({ statusCode: 200, headerByName, bodyText: JSON.stringify({ serverTime: 1 }) }),
    );

    const response = await client.fetchServerTime();

    expect(response.usedWeight).toBe(expectedWeight);
  });
});

describe("createBinancePublicClient: invalid symbol name", () => {
  it("fails without sending when the name cannot be encoded", async () => {
    const { client, transport } = createClientWithResult(createFixtureResult("openInterestOk.json"));

    const response = await client.fetchOpenInterest("\uD800USDT");

    expect(transport.pathList).toEqual([]);
    expect(response.outcome).toBe(ExchangeOutcomeEnum.Failed);
    expect(response.value).toBeNull();
    expect(response.httpStatus).toBeNull();
    expect(response.errorText).toBe("invalid symbol name");
    expect(response.sentAt).toBeLessThanOrEqual(response.receivedAt);
  });
});

describe("createBinancePublicClient: destroy", () => {
  it("destroys the transport", () => {
    const { client, transport } = createClientWithResult(createFailureResult("timeout"));

    client.destroy();

    expect(transport.destroyCallCount).toBe(1);
  });
});
