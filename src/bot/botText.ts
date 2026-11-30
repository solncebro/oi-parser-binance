import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { ProblemEvent } from "./bot.types.js";
import { formatDuration, formatUtcClock, formatUtcDateTime, pluralize } from "./botFormat.js";
import { GAP_WINDOW_MINUTE_COUNT, LAG_LOOKBACK_MINUTE_COUNT } from "./coverageAnalysis.js";
import type {
  BuildGapsBodyArgs,
  BuildGapsTextArgs,
  BuildLagBodyArgs,
  BuildLagTextArgs,
  BuildProblemsBodyArgs,
  BuildProblemsTextArgs,
  BuildStatusTextArgs,
} from "./botText.types.js";

const MAX_TEXT_LENGTH = 3500;
const GAP_LINE_LIMIT = 20;
const LAG_LINE_LIMIT = 15;
const EVENT_LINE_LIMIT = 10;
const VERSION_LENGTH = 8;
const STATUS_SNAPSHOT_COUNT = 10;
const EXCHANGE_WEIGHT_LIMIT = 2400;
const NONE_TEXT = "none";
const UNAVAILABLE_TEXT = "n/a";
const OK_OUTCOME_TEXT: string = ExchangeOutcomeEnum.Ok;
const LAG_EXPLANATION = "Quiet coins lag normally: a row appears when the exchange updates the value.";
const WHITESPACE_PATTERN = /\s+/g;

function fitText(buildText: (shownCount: number) => string, maxShownCount: number): string {
  let text = buildText(maxShownCount);

  for (let shownCount = maxShownCount - 1; text.length > MAX_TEXT_LENGTH && shownCount >= 0; shownCount -= 1) {
    text = buildText(shownCount);
  }

  return text.slice(0, MAX_TEXT_LENGTH);
}

function buildDatabaseUnavailableLine(databaseErrorText: string | null): string {
  return `Database unavailable: ${databaseErrorText ?? UNAVAILABLE_TEXT}`;
}

function orderAddressList(args: BuildStatusTextArgs): string[] {
  const knownSet = new Set(args.sourceAddressList);
  const lastSnapshot = args.snapshotList[args.snapshotList.length - 1];
  const extraList = [
    ...args.snapshotList.flatMap((snapshot) => Object.keys(snapshot.request.countByAddress)),
    ...args.snapshotList.flatMap((snapshot) => Object.keys(snapshot.request.maxUsedWeightByAddress)),
    ...(lastSnapshot?.context.pausedAddressList ?? []),
  ].filter((sourceAddress, index, list) => !knownSet.has(sourceAddress) && list.indexOf(sourceAddress) === index);

  return [...args.sourceAddressList, ...extraList.sort()];
}

function sumCountByAddress(args: BuildStatusTextArgs): Record<string, number> {
  const totalByAddress: Record<string, number> = {};

  for (const snapshot of args.snapshotList) {
    for (const [sourceAddress, count] of Object.entries(snapshot.request.countByAddress)) {
      totalByAddress[sourceAddress] = (totalByAddress[sourceAddress] ?? 0) + count;
    }
  }

  return totalByAddress;
}

function buildRequestLine(args: BuildStatusTextArgs, addressList: string[]): string {
  const snapshotCount = args.snapshotList.length;
  const prefix = `Requests (last ${String(STATUS_SNAPSHOT_COUNT)} min):`;

  if (snapshotCount === 0) {
    return `${prefix} no minute summaries yet`;
  }

  const totalByAddress = sumCountByAddress(args);
  const addressText = addressList
    .map(
      (sourceAddress, index) =>
        `address ${String(index + 1)}: ${String(Math.round((totalByAddress[sourceAddress] ?? 0) / snapshotCount))}`,
    )
    .join(", ");
  const addressPart = addressText === "" ? "" : ` (${addressText})`;
  const usedWeightList = args.snapshotList.flatMap((snapshot) =>
    Object.values(snapshot.request.maxUsedWeightByAddress),
  );
  const peakText =
    usedWeightList.length === 0
      ? `peak weight ${UNAVAILABLE_TEXT}`
      : `peak weight ${String(Math.max(...usedWeightList))} of ${String(EXCHANGE_WEIGHT_LIMIT)}`;
  const requestCount = args.snapshotList.reduce((sum, snapshot) => sum + snapshot.request.count, 0);

  return `${prefix} ${String(Math.round(requestCount / snapshotCount))} per minute${addressPart}; ${peakText}`;
}

function countExchangeErrors(args: BuildStatusTextArgs): number {
  return args.snapshotList.reduce(
    (sum, snapshot) =>
      sum +
      Object.entries(snapshot.request.countByOutcome)
        .filter(([outcome]) => outcome !== OK_OUTCOME_TEXT)
        .reduce((outcomeSum, [, count]) => outcomeSum + count, 0),
    0,
  );
}

function buildHealthLine(args: BuildStatusTextArgs, addressList: string[]): string {
  const lastSnapshot = args.snapshotList[args.snapshotList.length - 1];

  if (lastSnapshot === undefined) {
    return `Paused addresses: ${UNAVAILABLE_TEXT}; exchange errors: ${UNAVAILABLE_TEXT}; write failures: ${UNAVAILABLE_TEXT}`;
  }

  const pausedLabelList = addressList
    .map((sourceAddress, index) => ({ sourceAddress, label: `address ${String(index + 1)}` }))
    .filter((entry) => lastSnapshot.context.pausedAddressList.includes(entry.sourceAddress))
    .map((entry) => entry.label);
  const writeFailureCount = args.snapshotList.reduce((sum, snapshot) => sum + snapshot.write.failureCount, 0);

  return `Paused addresses: ${pausedLabelList.length === 0 ? NONE_TEXT : pausedLabelList.join(", ")}; exchange errors: ${String(countExchangeErrors(args))}; write failures: ${String(writeFailureCount)}`;
}

function buildStatusDatabaseLineList(args: BuildStatusTextArgs): string[] {
  const { coverage, lag } = args;

  if (args.databaseErrorText !== null || coverage === null) {
    return [`Coins: ${String(args.symbolCount)} in list`, buildDatabaseUnavailableLine(args.databaseErrorText)];
  }

  const lagLine =
    lag === null
      ? `Data lag: no rows in the last ${String(LAG_LOOKBACK_MINUTE_COUNT)} min`
      : `Data lag: median ${formatDuration(lag.medianLagMs)}, max ${formatDuration(lag.maxLagMs)}`;

  return [
    `Coins: ${String(args.symbolCount)} in list; ${String(coverage.lastMinuteSymbolCount)} complete in the last full minute; ${String(coverage.gapSymbolCount)} with gaps in the last hour`,
    lagLine,
  ];
}

function buildStatusText(args: BuildStatusTextArgs): string {
  const addressList = orderAddressList(args);
  const verdictLine =
    args.activeProblemCount === 0
      ? "Verdict: OK"
      : `Verdict: PROBLEMS — ${String(args.activeProblemCount)} active, see /problems`;

  return [
    `Status ${formatUtcDateTime(args.nowMs)}`,
    verdictLine,
    `Version ${args.appVersion.slice(0, VERSION_LENGTH)}, uptime ${formatDuration(args.uptimeMs)}`,
    ...buildStatusDatabaseLineList(args),
    buildRequestLine(args, addressList),
    buildHealthLine(args, addressList),
  ]
    .join("\n")
    .slice(0, MAX_TEXT_LENGTH);
}

function buildGapsBody(args: BuildGapsBodyArgs): string {
  const { coverage, expectedMinuteCount, shownCount } = args;
  const lineList = [
    `Gaps in the last ${String(GAP_WINDOW_MINUTE_COUNT)} min (expected ${String(expectedMinuteCount)} min per coin)`,
  ];

  if (coverage.gapSymbolCount === 0) {
    return [...lineList, "No gaps"].join("\n");
  }

  for (const gap of coverage.gapList.slice(0, shownCount)) {
    lineList.push(
      `${gap.symbol}  ${String(gap.presentMinuteCount)}/${String(expectedMinuteCount)}  ${String(gap.missingMinuteCount)}`,
    );
  }

  if (coverage.unknownSymbolCount > 0) {
    lineList.push(`${pluralize(coverage.unknownSymbolCount, "coin")} without any row`);
  }

  lineList.push(
    `Total: ${pluralize(coverage.gapSymbolCount, "coin")} with gaps, ${pluralize(coverage.totalMissingMinuteCount, "minute")} missing`,
  );

  return lineList.join("\n");
}

function buildGapsText(args: BuildGapsTextArgs): string {
  const { coverage } = args;

  if (args.databaseErrorText !== null || coverage === null) {
    return buildDatabaseUnavailableLine(args.databaseErrorText);
  }

  return fitText(
    (shownCount) => buildGapsBody({ coverage, expectedMinuteCount: args.expectedMinuteCount, shownCount }),
    Math.min(GAP_LINE_LIMIT, coverage.gapList.length),
  );
}

function buildLagBody(args: BuildLagBodyArgs): string {
  const { lag, shownCount } = args;
  const lineList = lag.lagList.slice(0, shownCount).map((entry) => `${entry.symbol}  ${formatDuration(entry.lagMs)}`);

  lineList.push(
    `Median ${formatDuration(lag.medianLagMs)}, ${pluralize(lag.behindSymbolCount, "coin")} behind more than 5 min`,
    LAG_EXPLANATION,
  );

  return lineList.join("\n");
}

function buildLagText(args: BuildLagTextArgs): string {
  const { lag } = args;

  if (args.databaseErrorText !== null) {
    return buildDatabaseUnavailableLine(args.databaseErrorText);
  }

  if (lag === null) {
    return `No rows in the last ${String(LAG_LOOKBACK_MINUTE_COUNT)} min`;
  }

  return fitText((shownCount) => buildLagBody({ lag, shownCount }), Math.min(LAG_LINE_LIMIT, lag.lagList.length));
}

function toOneLine(text: string): string {
  return text.replace(WHITESPACE_PATTERN, " ").trim();
}

function buildEventLine(event: ProblemEvent): string {
  const durationText = event.durationMs === null ? "" : ` (${formatDuration(event.durationMs)})`;

  return `${formatUtcClock(event.atMs)} ${event.kind}: ${event.title}${durationText}`;
}

function buildProblemsBody(args: BuildProblemsBodyArgs): string {
  const { shownCount } = args;
  const lineList: string[] = [];

  if (args.activeProblemList.length === 0) {
    lineList.push("No active problems");
  } else {
    lineList.push(`Active problems (${String(args.activeProblemList.length)}):`);

    for (const problem of args.activeProblemList.slice(0, shownCount)) {
      lineList.push(`- ${problem.title} (since ${formatUtcDateTime(problem.sinceMs)}): ${toOneLine(problem.text)}`);
    }
  }

  if (args.eventList.length > 0) {
    lineList.push("Recent events:", ...args.eventList.slice(-shownCount).map(buildEventLine));
  }

  return lineList.join("\n");
}

function buildProblemsText(args: BuildProblemsTextArgs): string {
  const eventList = [...args.eventList].sort((left, right) => left.atMs - right.atMs).slice(-EVENT_LINE_LIMIT);

  return fitText(
    (shownCount) => buildProblemsBody({ activeProblemList: args.activeProblemList, eventList, shownCount }),
    Math.max(args.activeProblemList.length, eventList.length),
  );
}

export { buildGapsText, buildLagText, buildProblemsText, buildStatusText, MAX_TEXT_LENGTH };
