import { mkdirSync, writeFileSync } from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "fapi.binance.com";
const REQUEST_TIMEOUT_MS = 15_000;
const KEPT_HEADER_NAME_LIST = ["content-type", "x-mbx-used-weight-1m", "retry-after"];
const KEPT_SYMBOL_FIELD_LIST = ["symbol", "pair", "contractType", "status", "quoteAsset", "baseAsset"];
const STOP_STATUS_LIST = [403, 418, 429];
const MAIN_SYMBOL_LIST = ["BTCUSDT", "ETHUSDT"];
const NON_ASCII_PATTERN = /[^\x00-\x7F]/;
const FIXTURE_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/binance/fixtures");

function getJson(requestPath) {
  return new Promise((resolve, reject) => {
    const request = https.request({ host: HOST, path: requestPath, method: "GET", timeout: REQUEST_TIMEOUT_MS }, (response) => {
      const chunkList = [];

      response.on("data", (chunk) => chunkList.push(chunk));
      response.on("end", () => {
        const headers = {};

        for (const headerName of KEPT_HEADER_NAME_LIST) {
          if (response.headers[headerName] !== undefined) {
            headers[headerName] = String(response.headers[headerName]);
          }
        }

        resolve({
          statusCode: response.statusCode ?? 0,
          headers,
          body: Buffer.concat(chunkList).toString("utf8"),
        });
      });
    });

    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
    request.end();
  });
}

function writeFixture(fileName, note, captured) {
  const fixture = {
    source: { capturedAt: new Date().toISOString(), note },
    statusCode: captured.statusCode,
    headers: captured.headers,
    body: captured.body,
  };

  writeFileSync(path.join(FIXTURE_DIRECTORY, fileName), `${JSON.stringify(fixture, null, 2)}\n`);
}

function trimExchangeInfo(captured) {
  const exchangeInfo = JSON.parse(captured.body);
  const symbolList = exchangeInfo.symbols;
  const pickedSymbolSet = new Set();
  const seenStatusSet = new Set();
  const seenContractTypeSet = new Set();
  const seenQuoteAssetSet = new Set();

  for (const symbolItem of symbolList) {
    if (MAIN_SYMBOL_LIST.includes(symbolItem.symbol) || NON_ASCII_PATTERN.test(symbolItem.symbol)) {
      pickedSymbolSet.add(symbolItem);
    }

    if (!seenStatusSet.has(symbolItem.status)) {
      seenStatusSet.add(symbolItem.status);
      pickedSymbolSet.add(symbolItem);
    }

    if (!seenContractTypeSet.has(symbolItem.contractType)) {
      seenContractTypeSet.add(symbolItem.contractType);
      pickedSymbolSet.add(symbolItem);
    }

    if (symbolItem.quoteAsset !== "USDT" && !seenQuoteAssetSet.has(symbolItem.quoteAsset)) {
      seenQuoteAssetSet.add(symbolItem.quoteAsset);
      pickedSymbolSet.add(symbolItem);
    }
  }

  const trimmedSymbolList = symbolList
    .filter((symbolItem) => pickedSymbolSet.has(symbolItem))
    .map((symbolItem) => Object.fromEntries(KEPT_SYMBOL_FIELD_LIST.map((fieldName) => [fieldName, symbolItem[fieldName]])));

  const trimmed = { ...exchangeInfo, assets: [], exchangeFilters: [], symbols: trimmedSymbolList };

  return {
    captured: { ...captured, body: JSON.stringify(trimmed) },
    summary: {
      totalSymbolCount: symbolList.length,
      keptSymbolCount: trimmedSymbolList.length,
      nonAsciiSymbolList: symbolList.filter((symbolItem) => NON_ASCII_PATTERN.test(symbolItem.symbol)).map((symbolItem) => symbolItem.symbol),
      tradingPerpetualUsdtCount: symbolList.filter(
        (symbolItem) =>
          symbolItem.contractType === "PERPETUAL" && symbolItem.status === "TRADING" && symbolItem.quoteAsset === "USDT",
      ).length,
      statusList: [...seenStatusSet],
      contractTypeList: [...seenContractTypeSet],
      nonUsdtQuoteAssetList: [...seenQuoteAssetSet],
    },
  };
}

async function main() {
  mkdirSync(FIXTURE_DIRECTORY, { recursive: true });

  const stepList = [
    { fileName: "openInterestOk.json", requestPath: "/fapi/v1/openInterest?symbol=BTCUSDT", note: "Captured live, not trimmed" },
    {
      fileName: "openInterestInvalidSymbol.json",
      requestPath: "/fapi/v1/openInterest?symbol=NOSUCHCOINUSDT",
      note: "Captured live, not trimmed",
    },
    { fileName: "serverTimeOk.json", requestPath: "/fapi/v1/time", note: "Captured live, not trimmed" },
    {
      fileName: "exchangeInfoTrimmed.json",
      requestPath: "/fapi/v1/exchangeInfo",
      note: "Captured live; assets and exchangeFilters emptied; symbols reduced to BTCUSDT, ETHUSDT, all non-ASCII symbols and one symbol per status, contractType and non-USDT quoteAsset; symbol fields reduced to symbol, pair, contractType, status, quoteAsset, baseAsset",
    },
  ];

  for (const step of stepList) {
    const captured = await getJson(step.requestPath);

    console.log(JSON.stringify({ request: step.requestPath, statusCode: captured.statusCode, headers: captured.headers, bodyLength: captured.body.length }));

    if (STOP_STATUS_LIST.includes(captured.statusCode)) {
      console.log(JSON.stringify({ stopped: true, statusCode: captured.statusCode }));
      process.exitCode = 1;

      return;
    }

    if (step.fileName === "exchangeInfoTrimmed.json") {
      const trimmed = trimExchangeInfo(captured);

      writeFixture(step.fileName, step.note, trimmed.captured);
      console.log(JSON.stringify(trimmed.summary));
    } else {
      writeFixture(step.fileName, step.note, captured);
      console.log(captured.body.slice(0, 300));
    }
  }
}

await main();
