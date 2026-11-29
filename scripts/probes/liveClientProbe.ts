import os from "node:os";

import { createBinancePublicClient } from "../../src/binance/binancePublicClient.js";
import { ExchangeOutcomeEnum } from "../../src/shared/oiParser.types.js";
import type { ExchangeResponse } from "../../src/shared/oiParser.types.js";

const REQUEST_TIMEOUT_MS = 10_000;
const MISSING_ADDRESS = "192.0.2.1";
const MISSING_ADDRESS_TIMEOUT_MS = 3000;
const SHORTEST_TIMEOUT_MS = 1;
const NON_ASCII_PATTERN = /[^\x20-\x7E]/;
const STOP_OUTCOME_LIST = [ExchangeOutcomeEnum.RateLimited, ExchangeOutcomeEnum.Banned, ExchangeOutcomeEnum.Forbidden];

function findSourceAddress(): string {
  const argumentAddress = process.argv[2];

  if (argumentAddress !== undefined) {
    return argumentAddress;
  }

  const addressList = Object.values(os.networkInterfaces())
    .flatMap((interfaceList) => interfaceList ?? [])
    .filter((interfaceItem) => interfaceItem.family === "IPv4" && !interfaceItem.internal)
    .map((interfaceItem) => interfaceItem.address);
  const firstAddress = addressList[0];

  if (firstAddress === undefined) {
    throw new Error("no external IPv4 address found");
  }

  return firstAddress;
}

function printStep(label: string, response: ExchangeResponse<unknown>, valueBrief: unknown): void {
  console.log(
    JSON.stringify({
      step: label,
      outcome: response.outcome,
      httpStatus: response.httpStatus,
      usedWeight: response.usedWeight,
      errorCode: response.errorCode,
      errorText: response.errorText,
      retryAfterMs: response.retryAfterMs,
      value: valueBrief,
      durationMs: response.receivedAt - response.sentAt,
    }),
  );

  if (STOP_OUTCOME_LIST.includes(response.outcome)) {
    console.log(JSON.stringify({ stopped: true, outcome: response.outcome }));
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const sourceAddress = findSourceAddress();
  const client = createBinancePublicClient({ sourceAddress, requestTimeoutMs: REQUEST_TIMEOUT_MS });

  console.log(JSON.stringify({ sourceAddress }));

  const serverTimeResponse = await client.fetchServerTime();

  printStep("serverTime", serverTimeResponse, serverTimeResponse.value);

  const symbolListResponse = await client.fetchTradingSymbolList();
  const nonAsciiSymbolList = (symbolListResponse.value ?? []).filter((symbol) => NON_ASCII_PATTERN.test(symbol));

  printStep("tradingSymbolList", symbolListResponse, {
    symbolCount: symbolListResponse.value?.length ?? null,
    nonAsciiSymbolList,
  });

  const btcResponse = await client.fetchOpenInterest("BTCUSDT");

  printStep("openInterest BTCUSDT", btcResponse, btcResponse.value);

  for (const symbol of nonAsciiSymbolList) {
    const nonAsciiResponse = await client.fetchOpenInterest(symbol);

    printStep(`openInterest ${symbol}`, nonAsciiResponse, nonAsciiResponse.value);
  }

  const invalidResponse = await client.fetchOpenInterest("NOSUCHCOINUSDT");

  printStep("openInterest NOSUCHCOINUSDT", invalidResponse, invalidResponse.value);
  client.destroy();

  const missingAddressClient = createBinancePublicClient({
    sourceAddress: MISSING_ADDRESS,
    requestTimeoutMs: MISSING_ADDRESS_TIMEOUT_MS,
  });
  const missingAddressResponse = await missingAddressClient.fetchServerTime();

  printStep(`serverTime from missing address ${MISSING_ADDRESS}`, missingAddressResponse, missingAddressResponse.value);
  missingAddressClient.destroy();

  const shortTimeoutClient = createBinancePublicClient({ sourceAddress, requestTimeoutMs: SHORTEST_TIMEOUT_MS });
  const shortTimeoutResponse = await shortTimeoutClient.fetchServerTime();

  printStep("serverTime with 1 ms timeout", shortTimeoutResponse, shortTimeoutResponse.value);
  shortTimeoutClient.destroy();
}

await main();
