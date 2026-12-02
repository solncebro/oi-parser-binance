import https from "node:https";

import { repairMarkdownV2, stripMarkdownV2 } from "@solncebro/telegram-engine";

import type { ActiveProblem, ProblemEvent } from "../../src/bot/bot.types.js";
import {
  FIXED_LINE_WIDTH,
  MAX_TEXT_LENGTH,
  MONO_LINE_WIDTH,
  escapeText,
  measureDisplayWidth,
} from "../../src/bot/botMarkup.js";
import { analyzeCoverage, analyzeLag } from "../../src/bot/coverageAnalysis.js";
import type { CoverageAnalysis, LagAnalysis } from "../../src/bot/coverageAnalysis.types.js";
import { buildGapsText } from "../../src/bot/gapsText.js";
import { buildLagText } from "../../src/bot/lagText.js";
import { buildMenuText } from "../../src/bot/menuText.js";
import { buildProblemsText } from "../../src/bot/problemsText.js";
import { createSnapshot } from "../../src/bot/snapshotRing.testHelper.js";
import { buildStatusText } from "../../src/bot/statusText.js";
import type { BuildStatusTextArgs } from "../../src/bot/statusText.types.js";
import type { MinuteSummarySnapshot } from "../../src/health/minuteSummary.types.js";

interface ReplyMarkup {
  inline_keyboard: { text: string; callback_data: string }[][];
}

interface Sample {
  name: string;
  text: string;
  replyMarkup?: ReplyMarkup;
}

interface OutgoingMessage {
  name: string;
  text: string;
  isMarkdown: boolean;
  replyMarkup?: ReplyMarkup;
}

interface SampleMetrics {
  length: number;
  repairCount: number;
  maxMono: number;
  maxPlain: number;
}

interface HttpResult {
  statusCode: number;
  body: string;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const NOW_MS = Date.now();
const APP_VERSION = "8f94e24ac0cb";
const UPTIME_MS = 29 * HOUR_MS;
const SYMBOL_COUNT = 522;
const EXPECTED_MINUTE_COUNT = 60;
const REQUESTS_PER_ADDRESS = 2088;
const PEAK_WEIGHT = 2094;
const SOURCE_ADDRESS_LIST = ["51.79.167.222", "51.79.226.16", "51.79.226.17", "51.79.226.18"];
const PAUSED_ADDRESS = "51.79.226.16";
const MONO_FENCE = "```";
const MONO_ESCAPE_PATTERN = /\\([\\`])/g;
const SEND_PAUSE_MS = 1200;
const REQUEST_TIMEOUT_MS = 15_000;
const EXCHANGE_INFO_TIMEOUT_MS = 30_000;
const TELEGRAM_HOST = "api.telegram.org";
const EXCHANGE_HOST = "fapi.binance.com";
const EXCHANGE_INFO_PATH = "/fapi/v1/exchangeInfo";
const LONG_NAME_LIMIT = 15;
const LONGEST_NAME_COUNT = 10;
const LATIN_NAME_PATTERN = /^[A-Za-z0-9]+$/;
const MASK = "***";
const USAGE_TEXT = "Usage: yarn tsx scripts/probes/sendBotReportSamples.ts [--symbols | --send]";
const MISSING_ENV_TEXT = "Sending needs TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID_LIST to be set";
const MENU_KEYBOARD: ReplyMarkup = {
  inline_keyboard: [
    [
      { text: "📋 Status", callback_data: "report:status" },
      { text: "🕳 Gaps", callback_data: "report:gaps" },
    ],
    [
      { text: "⏱ Lag", callback_data: "report:lag" },
      { text: "⚠️ Problems", callback_data: "report:problems" },
    ],
  ],
};
const REPORT_NAME_LIST = ["status", "gaps", "lag", "problems"];
const SAMPLE_MARK_TEXT = "SAMPLE — made-up numbers";
const WARNING_NAME = "warning";

function buildWarningText(messageCount: number): string {
  return (
    `SAMPLES: ${String(messageCount)} messages with made-up numbers follow. They show the new layout only. ` +
    "The application on the server is not touched."
  );
}

function buildReportKeyboard(report: string): ReplyMarkup {
  return {
    inline_keyboard: [
      [
        { text: "🔄 Refresh", callback_data: `refresh:${report}` },
        { text: "☰ Menu", callback_data: "menu" },
      ],
    ],
  };
}

function readReportName(sampleName: string): string | undefined {
  return REPORT_NAME_LIST.find((report) => sampleName === report || sampleName.startsWith(`${report}-`));
}

function attachKeyboard(sample: Sample): Sample {
  const report = readReportName(sample.name);

  if (sample.replyMarkup !== undefined || report === undefined) {
    return sample;
  }

  return { ...sample, replyMarkup: buildReportKeyboard(report) };
}

function buildOutgoingList(sampleList: Sample[]): OutgoingMessage[] {
  const markLine = `_${escapeText(SAMPLE_MARK_TEXT)}_`;
  const sampleMessageList = sampleList.map((sample) => ({
    name: sample.name,
    text: `${markLine}\n${sample.text}`,
    isMarkdown: true,
    replyMarkup: sample.replyMarkup,
  }));

  return [
    { name: WARNING_NAME, text: buildWarningText(sampleList.length), isMarkdown: false },
    ...sampleMessageList,
  ];
}

const LONG_PROBLEM_TEXT =
  "Data lag: median 3 min 20 s, 14 coins behind more than 5 min (worst: 1000000BABYDOGEUSDT 9 min 1 s, " +
  "币安人生USDT 8 min 41 s, SOLUSDT 7 min 3 s) _ * [ ] ( ) . ! - the exchange has not updated these values, " +
  "check exchange status and the last minute summary";

function readLineLength(line: string): number {
  return Array.from(line).length;
}

function createSymbolList(extraList: string[]): string[] {
  const fillerCount = SYMBOL_COUNT - extraList.length;

  return [...extraList, ...Array.from({ length: fillerCount }, (_, index) => `COIN${String(index)}USDT`)];
}

function createCoverage(symbolList: string[], missingByName: Record<string, number>, noRowList: string[]): CoverageAnalysis {
  const minuteCountBySymbol: Record<string, number> = {};

  for (const symbol of symbolList) {
    if (!noRowList.includes(symbol)) {
      minuteCountBySymbol[symbol] = EXPECTED_MINUTE_COUNT - (missingByName[symbol] ?? 0);
    }
  }

  return analyzeCoverage({
    minuteCountBySymbol,
    lastMinuteSymbolCount: symbolList.length - Object.keys(missingByName).length - noRowList.length,
    symbolList,
    expectedMinuteCount: EXPECTED_MINUTE_COUNT,
  });
}

function createLag(symbolList: string[], lagBySymbolMs: Record<string, number>): LagAnalysis | null {
  const lastTimeBySymbol: Record<string, number> = {};

  symbolList.forEach((symbol, index) => {
    lastTimeBySymbol[symbol] = NOW_MS - (lagBySymbolMs[symbol] ?? 5000 + (index % 40) * 1000);
  });

  return analyzeLag({ lastTimeBySymbol, symbolList, serverTimeMs: NOW_MS });
}

function createSnapshotList(count: number, customize: (index: number) => Partial<MinuteSummarySnapshot>): MinuteSummarySnapshot[] {
  return Array.from({ length: count }, (_, index) => {
    const snapshot = createSnapshot({
      count: REQUESTS_PER_ADDRESS * SOURCE_ADDRESS_LIST.length,
      countByAddress: Object.fromEntries(SOURCE_ADDRESS_LIST.map((address) => [address, REQUESTS_PER_ADDRESS])),
      maxUsedWeightByAddress: Object.fromEntries(
        SOURCE_ADDRESS_LIST.map((address, addressIndex) => [address, addressIndex === 0 ? PEAK_WEIGHT : 2060]),
      ),
      countByOutcome: { ok: REQUESTS_PER_ADDRESS * SOURCE_ADDRESS_LIST.length },
    });

    return { ...snapshot, ...customize(index) };
  });
}

function createProblem(title: string, text: string, ageMs: number): ActiveProblem {
  return { key: title, title, text, sinceMs: NOW_MS - ageMs };
}

function createStatusArgs(overrides: Partial<BuildStatusTextArgs>): BuildStatusTextArgs {
  const symbolList = createSymbolList([]);

  return {
    nowMs: NOW_MS,
    appVersion: APP_VERSION,
    uptimeMs: UPTIME_MS,
    sourceAddressList: SOURCE_ADDRESS_LIST,
    snapshotList: createSnapshotList(10, () => ({})),
    symbolCount: SYMBOL_COUNT,
    activeProblemList: [],
    coverage: createCoverage(symbolList, {}, []),
    lag: createLag(symbolList, { COIN7USDT: 193_000 }),
    databaseErrorText: null,
    ...overrides,
  };
}

function createStatusProblemsArgs(): BuildStatusTextArgs {
  const gapNameList = Array.from({ length: 37 }, (_, index) => `COIN${String(index)}USDT`);
  const symbolList = createSymbolList([]);
  const missingByName = Object.fromEntries(gapNameList.map((symbol, index) => [symbol, 3 + (index % 12)]));
  const snapshotList = createSnapshotList(10, (index) => {
    const base = createSnapshot({
      count: REQUESTS_PER_ADDRESS * SOURCE_ADDRESS_LIST.length,
      countByAddress: Object.fromEntries(SOURCE_ADDRESS_LIST.map((address) => [address, REQUESTS_PER_ADDRESS])),
      maxUsedWeightByAddress: Object.fromEntries(
        SOURCE_ADDRESS_LIST.map((address, addressIndex) => [address, addressIndex === 0 ? PEAK_WEIGHT : 2060]),
      ),
      countByOutcome: index < 4 ? { ok: 8340, rateLimited: 12 } : { ok: 8352 },
      failureCount: index === 5 ? 1 : 0,
      pausedAddressList: index === 9 ? [PAUSED_ADDRESS] : [],
    });

    return base;
  });

  return createStatusArgs({
    snapshotList,
    activeProblemList: [
      createProblem(
        "Address 51.79.226.16 paused",
        "Address 51.79.226.16 paused: rateLimited until 14:07 UTC.",
        47 * MINUTE_MS,
      ),
      createProblem("Data lag", "Data lag: median 3 min, 11 coins behind more than 5 min", 18 * MINUTE_MS),
    ],
    coverage: createCoverage(symbolList, missingByName, []),
    lag: createLag(symbolList, { COIN1USDT: 412_000, COIN2USDT: 372_000, COIN3USDT: 340_000 }),
  });
}

function createGapsSample(name: string, missingByName: Record<string, number>, noRowList: string[]): Sample {
  const symbolList = createSymbolList([...Object.keys(missingByName), ...noRowList]);
  const coverage = createCoverage(symbolList, missingByName, noRowList);

  return {
    name,
    text: buildGapsText({ nowMs: NOW_MS, expectedMinuteCount: EXPECTED_MINUTE_COUNT, coverage, databaseErrorText: null }),
  };
}

function createLongGapMap(): Record<string, number> {
  return Object.fromEntries(
    Array.from({ length: 25 }, (_, index) => [`GAPCOIN${String(index).padStart(2, "0")}USDT`, 2 + index]),
  );
}

function createEvent(args: Partial<ProblemEvent> & Pick<ProblemEvent, "atMs" | "kind" | "key" | "title">): ProblemEvent {
  return { durationMs: null, ...args };
}

function createProblemsSamples(): Sample[] {
  const activeList = [
    createProblem("Address 51.79.226.16 paused", "Address 51.79.226.16 paused: rateLimited until 14:07 UTC.", 47 * MINUTE_MS),
    createProblem("Data lag", LONG_PROBLEM_TEXT, 18 * MINUTE_MS),
  ];
  const activeEventList = [
    createEvent({ atMs: NOW_MS - 18 * MINUTE_MS, kind: "raised", key: "data-lag", title: "Data lag" }),
    createEvent({ atMs: NOW_MS - 31 * MINUTE_MS, kind: "resolved", key: "exchange-silent", title: "Exchange silent", durationMs: 3 * MINUTE_MS }),
    createEvent({ atMs: NOW_MS - 34 * MINUTE_MS, kind: "raised", key: "exchange-silent", title: "Exchange silent" }),
    createEvent({ atMs: NOW_MS - 47 * MINUTE_MS, kind: "raised", key: "address", title: "Address 51.79.226.16 paused" }),
    createEvent({ atMs: NOW_MS - 3 * HOUR_MS, kind: "resolved", key: "clock-drift", title: "Clock drift", durationMs: 25 * MINUTE_MS }),
  ];
  const quietEventList = [
    createEvent({ atMs: NOW_MS - 2 * HOUR_MS, kind: "resolved", key: "address", title: "Address 51.79.226.16 paused", durationMs: 12 * MINUTE_MS }),
    createEvent({ atMs: NOW_MS - 3 * HOUR_MS, kind: "raised", key: "address", title: "Address 51.79.226.16 paused" }),
    createEvent({ atMs: NOW_MS - 5 * HOUR_MS, kind: "resolved", key: "data-lag", title: "Data lag", durationMs: 9 * MINUTE_MS }),
  ];

  return [
    { name: "problems-active", text: buildProblemsText({ nowMs: NOW_MS, activeProblemList: activeList, eventList: activeEventList }) },
    { name: "problems-none", text: buildProblemsText({ nowMs: NOW_MS, activeProblemList: [], eventList: quietEventList }) },
  ];
}

function createLagSamples(): Sample[] {
  const symbolList = createSymbolList(["1000000BABYDOGEUSDT", "币安人生USDT"]);
  const lag = createLag(symbolList, { "1000000BABYDOGEUSDT": 552_000, 币安人生USDT: 341_000, COIN3USDT: 180_000 });

  return [
    { name: "lag", text: buildLagText({ nowMs: NOW_MS, lag, databaseErrorText: null }) },
    { name: "lag-no-rows", text: buildLagText({ nowMs: NOW_MS, lag: null, databaseErrorText: null }) },
  ];
}

function createStatusSamples(): Sample[] {
  const justStartedSymbolList = createSymbolList([]);
  const justStartedCoverage = analyzeCoverage({
    minuteCountBySymbol: {},
    lastMinuteSymbolCount: 0,
    symbolList: justStartedSymbolList,
    expectedMinuteCount: 0,
  });

  return [
    { name: "status-ok", text: buildStatusText(createStatusArgs({})) },
    { name: "status-problems", text: buildStatusText(createStatusProblemsArgs()) },
    {
      name: "status-just-started",
      text: buildStatusText(
        createStatusArgs({
          uptimeMs: 95_000,
          snapshotList: createSnapshotList(1, () => ({})),
          coverage: justStartedCoverage,
        }),
      ),
    },
    {
      name: "status-database-down",
      text: buildStatusText(
        createStatusArgs({ coverage: null, lag: null, databaseErrorText: "connect ECONNREFUSED 127.0.0.1:5432" }),
      ),
    },
  ];
}

function createGapsSampleList(): Sample[] {
  const namedGapList = {
    "1000000BABYDOGEUSDT": 11,
    "币安人生USDT": 7,
    "我踏马来了USDT": 4,
    "1000PEPEUSDT": 3,
    DOGEUSDT: 2,
    SOLUSDT: 2,
    XRPUSDT: 1,
    ADAUSDT: 1,
  };
  const noRowList = ["NEWCOIN1USDT", "NEWCOIN2USDT", "NEWCOIN3USDT"];

  return [
    createGapsSample("gaps", namedGapList, noRowList),
    createGapsSample("gaps-none", {}, []),
    createGapsSample("gaps-long-list", createLongGapMap(), []),
  ];
}

function buildSampleList(): Sample[] {
  const [statusOk, statusProblems, statusJustStarted, statusDatabaseDown] = createStatusSamples();
  const [gaps, gapsNone, gapsLongList] = createGapsSampleList();
  const [lag, lagNoRows] = createLagSamples();
  const [problemsActive, problemsNone] = createProblemsSamples();
  const sampleList = [
    { name: "menu", text: buildMenuText(), replyMarkup: MENU_KEYBOARD },
    statusOk,
    statusProblems,
    statusJustStarted,
    statusDatabaseDown,
    gaps,
    gapsNone,
    gapsLongList,
    lag,
    lagNoRows,
    problemsActive,
    problemsNone,
  ];

  return sampleList.filter((sample): sample is Sample => sample !== undefined).map(attachKeyboard);
}

function splitByMonoBlock(text: string): { monoLineList: string[]; outsideLineList: string[] } {
  const monoLineList: string[] = [];
  const outsideLineList: string[] = [];
  let isInsideMono = false;

  for (const line of text.split("\n")) {
    if (line === MONO_FENCE) {
      isInsideMono = !isInsideMono;
    } else if (isInsideMono) {
      monoLineList.push(line.replace(MONO_ESCAPE_PATTERN, "$1"));
    } else {
      outsideLineList.push(line);
    }
  }

  return { monoLineList, outsideLineList };
}

function readLongestLine(
  lineList: string[],
  measureLine: (line: string) => number,
): { line: string; length: number } {
  let longestLine = "";

  for (const line of lineList) {
    if (measureLine(line) > measureLine(longestLine)) {
      longestLine = line;
    }
  }

  return { line: longestLine, length: measureLine(longestLine) };
}

function measureSample(text: string): SampleMetrics & { longestMonoLine: string } {
  const { monoLineList, outsideLineList } = splitByMonoBlock(text);
  const longestMono = readLongestLine(monoLineList, measureDisplayWidth);
  const longestPlain = readLongestLine(stripMarkdownV2(outsideLineList.join("\n")).split("\n"), readLineLength);

  return {
    length: text.length,
    repairCount: repairMarkdownV2(text).repairList.length,
    maxMono: longestMono.length,
    maxPlain: longestPlain.length,
    longestMonoLine: longestMono.line,
  };
}

function runDry(): void {
  const sampleList = buildSampleList();
  const overWidthNameList: string[] = [];
  const repairedNameList: string[] = [];
  const maxima = { length: 0, repairCount: 0, maxMono: 0, maxPlain: 0 };

  for (const sample of sampleList) {
    const metrics = measureSample(sample.text);

    process.stdout.write(`=== ${sample.name}\n`);
    process.stdout.write(
      `length=${String(metrics.length)} repairs=${String(metrics.repairCount)} maxMono=${String(metrics.maxMono)} maxPlain=${String(metrics.maxPlain)}\n`,
    );

    if (metrics.maxMono > MONO_LINE_WIDTH) {
      process.stdout.write(`longestMonoLine=${metrics.longestMonoLine}\n`);
      overWidthNameList.push(sample.name);
    }

    if (metrics.repairCount > 0) {
      repairedNameList.push(sample.name);
    }

    maxima.length = Math.max(maxima.length, metrics.length);
    maxima.repairCount = Math.max(maxima.repairCount, metrics.repairCount);
    maxima.maxMono = Math.max(maxima.maxMono, metrics.maxMono);
    maxima.maxPlain = Math.max(maxima.maxPlain, metrics.maxPlain);
    process.stdout.write(`${stripMarkdownV2(sample.text)}\n\n`);
  }

  process.stdout.write(
    `SUMMARY samples=${String(sampleList.length)} maxLength=${String(maxima.length)} (limit ${String(MAX_TEXT_LENGTH)}) ` +
      `maxRepairs=${String(maxima.repairCount)} maxMono=${String(maxima.maxMono)} (width ${String(MONO_LINE_WIDTH)}) ` +
      `maxPlain=${String(maxima.maxPlain)} (width ${String(FIXED_LINE_WIDTH)}) ` +
      `overMonoWidth=[${overWidthNameList.join(",")}] withRepairs=[${repairedNameList.join(",")}]\n`,
  );
}

function getText(host: string, requestPath: string, timeoutMs: number): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const request = https.request({ host, path: requestPath, method: "GET", timeout: timeoutMs }, (response) => {
      const chunkList: Buffer[] = [];

      response.on("data", (chunk: Buffer) => chunkList.push(chunk));
      response.on("end", () =>
        resolve({ statusCode: response.statusCode ?? 0, body: Buffer.concat(chunkList).toString("utf8") }),
      );
    });

    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
    request.end();
  });
}

function postJson(token: string, payload: object): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const requestBody = JSON.stringify(payload);
    const request = https.request(
      {
        host: TELEGRAM_HOST,
        path: `/bot${token}/sendMessage`,
        method: "POST",
        timeout: REQUEST_TIMEOUT_MS,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(requestBody) },
      },
      (response) => {
        const chunkList: Buffer[] = [];

        response.on("data", (chunk: Buffer) => chunkList.push(chunk));
        response.on("end", () =>
          resolve({ statusCode: response.statusCode ?? 0, body: Buffer.concat(chunkList).toString("utf8") }),
        );
      },
    );

    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
    request.end(requestBody);
  });
}

interface ExchangeSymbolItem {
  symbol: string;
  contractType: string;
  status: string;
  quoteAsset: string;
}

async function runSymbols(): Promise<number> {
  const result = await getText(EXCHANGE_HOST, EXCHANGE_INFO_PATH, EXCHANGE_INFO_TIMEOUT_MS);

  if (result.statusCode !== 200) {
    process.stdout.write(`exchangeInfo failed: HTTP ${String(result.statusCode)}\n`);

    return 1;
  }

  const parsed = JSON.parse(result.body) as { symbols: ExchangeSymbolItem[] };
  const nameList = parsed.symbols
    .filter((item) => item.contractType === "PERPETUAL" && item.status === "TRADING" && item.quoteAsset === "USDT")
    .map((item) => item.symbol);
  const sortedList = [...nameList].sort((left, right) => {
    const lengthDiff = readLineLength(right) - readLineLength(left);

    return lengthDiff !== 0 ? lengthDiff : left.localeCompare(right);
  });
  const longestName = sortedList[0] ?? "";

  process.stdout.write(`symbolCount=${String(nameList.length)}\n`);
  process.stdout.write(`longestNameLength=${String(readLineLength(longestName))}\n`);
  process.stdout.write(`longest${String(LONGEST_NAME_COUNT)}:\n`);

  for (const name of sortedList.slice(0, LONGEST_NAME_COUNT)) {
    process.stdout.write(`  ${name} ${String(readLineLength(name))}\n`);
  }

  process.stdout.write(
    `namesLongerThan${String(LONG_NAME_LIMIT)}=${String(nameList.filter((name) => readLineLength(name) > LONG_NAME_LIMIT).length)}\n`,
  );
  process.stdout.write(
    `namesNotLatinAlphanumeric=${String(nameList.filter((name) => !LATIN_NAME_PATTERN.test(name)).length)}\n`,
  );

  return 0;
}

function createRedactor(token: string, chatId: string): (text: string) => string {
  const secretPart = token.slice(token.indexOf(":") + 1);

  return (text) => {
    let result = text;

    for (const needle of [token, secretPart, chatId]) {
      if (needle !== "") {
        result = result.split(needle).join(MASK);
      }
    }

    return result;
  };
}

function sleep(durationMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

function readTelegramReply(body: string): { ok: boolean; errorCode?: number; description?: string } {
  try {
    const parsed = JSON.parse(body) as { ok?: boolean; error_code?: number; description?: string };

    return { ok: parsed.ok === true, errorCode: parsed.error_code, description: parsed.description };
  } catch {
    return { ok: false, description: "response is not JSON" };
  }
}

async function runSend(): Promise<number> {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? "";
  const chatId = (process.env.TELEGRAM_CHAT_ID_LIST ?? "").split(",")[0]?.trim() ?? "";

  if (token === "" || chatId === "") {
    process.stderr.write(`${MISSING_ENV_TEXT}\n`);

    return 2;
  }

  const redact = createRedactor(token, chatId);
  const outgoingList = buildOutgoingList(buildSampleList());
  let failedCount = 0;

  for (const [index, sample] of outgoingList.entries()) {
    if (index > 0) {
      await sleep(SEND_PAUSE_MS);
    }

    const payload: Record<string, unknown> = { chat_id: chatId, text: sample.text };

    if (sample.isMarkdown) {
      payload.parse_mode = "MarkdownV2";
    }

    if (sample.replyMarkup !== undefined) {
      payload.reply_markup = sample.replyMarkup;
    }

    try {
      const result = await postJson(token, payload);
      const reply = readTelegramReply(result.body);
      const isAccepted = result.statusCode === 200 && reply.ok;
      const line: Record<string, unknown> = { sample: sample.name, statusCode: result.statusCode, ok: isAccepted };

      if (!isAccepted) {
        failedCount += 1;
        line.error_code = reply.errorCode;
        line.description = redact(reply.description ?? "");
      }

      process.stdout.write(`${JSON.stringify(line)}\n`);
    } catch (error) {
      failedCount += 1;
      process.stdout.write(
        `${JSON.stringify({ sample: sample.name, statusCode: 0, ok: false, error: redact(error instanceof Error ? error.message : String(error)) })}\n`,
      );
    }
  }

  return failedCount === 0 ? 0 : 1;
}

async function main(): Promise<number> {
  const mode = process.argv[2];

  if (mode === undefined) {
    runDry();

    return 0;
  }

  if (mode === "--symbols") {
    return runSymbols();
  }

  if (mode === "--send") {
    return runSend();
  }

  process.stderr.write(`${USAGE_TEXT}\n`);

  return 2;
}

main().then(
  (exitCode) => {
    process.exitCode = exitCode;
  },
  (error: unknown) => {
    process.stderr.write(`Probe failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
