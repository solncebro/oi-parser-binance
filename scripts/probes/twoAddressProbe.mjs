// Live probe: does Binance count the request weight separately for two source addresses of one server?
// Verified on 2026-11-28 (see docs/research-facts.md, section 2).
// Usage: node twoAddressProbe.mjs <main address> <extra address>
// Run on the server without copying the file:
//   ssh <user>@<server> 'source ~/.nvm/nvm.sh && node --input-type=module - <main address> <extra address>' < scripts/probes/twoAddressProbe.mjs
// Both addresses must be present on the server's interface. Sends about 1100 public read requests.

import https from "node:https";

const [MAIN_ADDRESS, EXTRA_ADDRESS] = process.argv.slice(2);

if (!MAIN_ADDRESS || !EXTRA_ADDRESS) {
  console.error("Usage: node twoAddressProbe.mjs <main address> <extra address>");
  process.exit(2);
}

const HOST = "fapi.binance.com";
const TIME_PATH = "/fapi/v1/time";
const SINGLE_SYMBOL_PATH = "/fapi/v1/openInterest?symbol=BTCUSDT";
const EXCHANGE_INFO_PATH = "/fapi/v1/exchangeInfo";
const MAIN_SERIES_LENGTH = 20;
const EXTRA_SERIES_LENGTH = 10;
const ROUND_CONCURRENCY = 50;
const MINUTE_MS = 60_000;
const MINUTE_OFFSET_MS = 3_000;
const REQUEST_TIMEOUT_MS = 10_000;
const STOP_STATUS_LIST = [403, 418, 429];

const agentByAddress = new Map(
  [MAIN_ADDRESS, EXTRA_ADDRESS].map((address) => [
    address,
    new https.Agent({ keepAlive: true, maxSockets: 100 }),
  ]),
);

let isStopRequested = false;

function sleep(durationMs) {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

// Binance resets the per-address weight counter on the minute boundary,
// so every phase starts a few seconds into a fresh minute.
async function waitForMinuteStart() {
  const now = Date.now();
  const target = Math.ceil(now / MINUTE_MS) * MINUTE_MS + MINUTE_OFFSET_MS;

  await sleep(target - now);
}

function sendRequest(address, path) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const atIso = new Date(startedAt).toISOString();
    const request = https.request(
      {
        host: HOST,
        path,
        method: "GET",
        agent: agentByAddress.get(address),
        localAddress: address,
        family: 4,
        timeout: REQUEST_TIMEOUT_MS,
      },
      (response) => {
        // The socket is read here: after "end" it may already be detached.
        const socketAddress = response.socket?.localAddress ?? null;
        const chunkList = [];

        response.on("data", (chunk) => chunkList.push(chunk));
        response.on("end", () => {
          const status = response.statusCode ?? 0;

          if (STOP_STATUS_LIST.includes(status)) {
            isStopRequested = true;
          }

          resolve({
            address,
            status,
            usedWeight: Number(response.headers["x-mbx-used-weight-1m"] ?? Number.NaN),
            socketAddress,
            atIso,
            elapsedMs: Date.now() - startedAt,
            body: Buffer.concat(chunkList).toString("utf8"),
          });
        });
      },
    );

    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", (error) =>
      resolve({
        address,
        status: 0,
        usedWeight: Number.NaN,
        socketAddress: null,
        atIso,
        elapsedMs: Date.now() - startedAt,
        body: "",
        errorText: error.message,
      }),
    );
    request.end();
  });
}

function toBrief(label, result) {
  return {
    label,
    address: result.address,
    status: result.status,
    usedWeight: result.usedWeight,
    socketAddress: result.socketAddress,
    atIso: result.atIso,
    errorText: result.errorText,
  };
}

function toSeriesBrief(label, resultList) {
  return {
    label,
    address: resultList[0]?.address,
    usedWeightList: resultList.map((result) => result.usedWeight),
    statusList: [...new Set(resultList.map((result) => result.status))],
    socketAddressList: [...new Set(resultList.map((result) => result.socketAddress))],
    firstAtIso: resultList[0]?.atIso,
    lastAtIso: resultList.at(-1)?.atIso,
  };
}

async function sendSeries(address, path, length) {
  const resultList = [];

  for (let index = 0; index < length && !isStopRequested; index += 1) {
    resultList.push(await sendRequest(address, path));
  }

  return resultList;
}

async function runCountPhase() {
  await waitForMinuteStart();

  const stepList = [];

  stepList.push(toBrief("main first", await sendRequest(MAIN_ADDRESS, TIME_PATH)));
  stepList.push(toBrief("extra first", await sendRequest(EXTRA_ADDRESS, TIME_PATH)));
  stepList.push(
    toSeriesBrief("main series", await sendSeries(MAIN_ADDRESS, SINGLE_SYMBOL_PATH, MAIN_SERIES_LENGTH)),
  );
  stepList.push(toBrief("extra after main series", await sendRequest(EXTRA_ADDRESS, TIME_PATH)));
  stepList.push(
    toSeriesBrief("extra series", await sendSeries(EXTRA_ADDRESS, SINGLE_SYMBOL_PATH, EXTRA_SERIES_LENGTH)),
  );
  stepList.push(toBrief("main after extra series", await sendRequest(MAIN_ADDRESS, TIME_PATH)));

  return stepList;
}

async function readSymbolList() {
  const result = await sendRequest(MAIN_ADDRESS, EXCHANGE_INFO_PATH);

  if (result.status !== 200) {
    throw new Error(`exchangeInfo status ${result.status} ${result.errorText ?? ""}`);
  }

  const parsed = JSON.parse(result.body);

  return parsed.symbols
    .filter(
      (item) => item.contractType === "PERPETUAL" && item.status === "TRADING" && item.quoteAsset === "USDT",
    )
    .map((item) => item.symbol);
}

async function runRound(address, symbolList) {
  const startedAt = Date.now();
  const countByStatus = {};
  const socketAddressSet = new Set();
  const errorTextSet = new Set();
  let maxUsedWeight = 0;
  let requestCount = 0;
  let cursor = 0;

  async function runWorker() {
    while (cursor < symbolList.length && !isStopRequested) {
      const symbol = symbolList[cursor];

      cursor += 1;

      const result = await sendRequest(address, `/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`);

      requestCount += 1;
      countByStatus[result.status] = (countByStatus[result.status] ?? 0) + 1;

      if (result.socketAddress !== null) {
        socketAddressSet.add(result.socketAddress);
      }

      if (result.errorText !== undefined && errorTextSet.size < 3) {
        errorTextSet.add(result.errorText);
      }

      if (Number.isFinite(result.usedWeight)) {
        maxUsedWeight = Math.max(maxUsedWeight, result.usedWeight);
      }
    }
  }

  await Promise.all(Array.from({ length: ROUND_CONCURRENCY }, runWorker));

  return {
    address,
    requestCount,
    countByStatus,
    maxUsedWeight,
    socketAddressList: [...socketAddressSet],
    errorTextList: [...errorTextSet],
    startedAtIso: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
  };
}

async function runLoadPhase(symbolList) {
  await waitForMinuteStart();

  const [mainRound, extraRound] = await Promise.all([
    runRound(MAIN_ADDRESS, symbolList),
    runRound(EXTRA_ADDRESS, symbolList),
  ]);
  const mainFinal = toBrief("main final", await sendRequest(MAIN_ADDRESS, TIME_PATH));
  const extraFinal = toBrief("extra final", await sendRequest(EXTRA_ADDRESS, TIME_PATH));

  return { mainRound, extraRound, mainFinal, extraFinal };
}

const output = {
  startedAtIso: new Date().toISOString(),
  mainAddress: MAIN_ADDRESS,
  extraAddress: EXTRA_ADDRESS,
};

try {
  output.countPhase = await runCountPhase();

  if (!isStopRequested) {
    const symbolList = await readSymbolList();

    output.symbolCount = symbolList.length;
    output.loadPhase = await runLoadPhase(symbolList);
  }
} catch (error) {
  output.errorText = error instanceof Error ? error.message : String(error);
} finally {
  for (const agent of agentByAddress.values()) {
    agent.destroy();
  }
}

output.isStopRequested = isStopRequested;
output.finishedAtIso = new Date().toISOString();

for (const [key, value] of Object.entries(output)) {
  console.log(`${key} = ${JSON.stringify(value)}`);
}
