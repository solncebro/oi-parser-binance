import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import { formatDuration } from "./botFormat.js";
import {
  WARNING_MARK,
  bold,
  buildHeaderLineList,
  buildKeyValueLine,
  buildMonoBlock,
  escapeText,
  joinSectionList,
  limitFreeText,
} from "./botMarkup.js";
import { LAG_LOOKBACK_MINUTE_COUNT } from "./coverageAnalysis.js";
import type { BuildStatusTextArgs } from "./statusText.types.js";

const PROBLEM_LINE_LIMIT = 5;
const VERSION_LENGTH = 8;
const EXCHANGE_WEIGHT_LIMIT = 2400;
const NONE_TEXT = "none";
const UNAVAILABLE_TEXT = "n/a";
const OK_OUTCOME_TEXT: string = ExchangeOutcomeEnum.Ok;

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

function markValue(value: string, isMarked: boolean): string {
  return isMarked ? `${value} ${WARNING_MARK}` : value;
}

function markCount(count: number): string {
  return markValue(String(count), count > 0);
}

function buildSection(title: string, lineList: string[]): string {
  return `${bold(title)}\n${buildMonoBlock(lineList)}`;
}

function buildSectionWithNote(title: string, lineList: string[], noteText: string): string {
  return `${buildSection(title, lineList)}\n${escapeText(noteText)}`;
}

function buildHeaderSection(args: BuildStatusTextArgs): string {
  const problemCount = args.activeProblemList.length;
  const isDatabaseDown = args.databaseErrorText !== null || args.coverage === null;

  if (problemCount === 0 && isDatabaseDown) {
    return buildHeaderLineList({ icon: "🟡", title: "STATUS — DATABASE UNAVAILABLE", nowMs: args.nowMs }).join("\n");
  }

  const icon = problemCount === 0 ? "🟢" : "🔴";
  const problemWord = problemCount === 1 ? "PROBLEM" : "PROBLEMS";
  const title = problemCount === 0 ? "STATUS — OK" : `STATUS — ${String(problemCount)} ${problemWord}`;

  return buildHeaderLineList({ icon, title, nowMs: args.nowMs }).join("\n");
}

function buildProblemSection(args: BuildStatusTextArgs): string {
  const { activeProblemList } = args;

  if (activeProblemList.length === 0) {
    return "";
  }

  const problemLineList = activeProblemList
    .slice(0, PROBLEM_LINE_LIMIT)
    .map((problem) => escapeText(`• ${problem.title} — ${formatDuration(args.nowMs - problem.sinceMs)}`));
  const hiddenCount = activeProblemList.length - PROBLEM_LINE_LIMIT;
  const hiddenLineList = hiddenCount > 0 ? [escapeText(`…and ${String(hiddenCount)} more`)] : [];

  return [bold("Active problems"), ...problemLineList, ...hiddenLineList, escapeText("Details: /problems")].join("\n");
}

function buildAppSection(args: BuildStatusTextArgs): string {
  return buildSection("App", [
    buildKeyValueLine("Version", args.appVersion.slice(0, VERSION_LENGTH)),
    buildKeyValueLine("Uptime", formatDuration(args.uptimeMs)),
  ]);
}

function buildCoinsSection(args: BuildStatusTextArgs): string {
  const { coverage } = args;
  const inListLine = buildKeyValueLine("In list", args.symbolCount);

  if (args.databaseErrorText !== null || coverage === null) {
    const errorText = limitFreeText(args.databaseErrorText ?? UNAVAILABLE_TEXT);

    return buildSectionWithNote("Coins", [inListLine], `${WARNING_MARK} Database unavailable: ${errorText}`);
  }

  if (coverage.expectedMinuteCount === 0) {
    return buildSectionWithNote("Coins", [inListLine], "Waiting for the first full minute since the start");
  }

  return buildSection("Coins", [
    inListLine,
    buildKeyValueLine("Full last minute", coverage.lastMinuteSymbolCount),
    buildKeyValueLine("With gaps, 1 h", markCount(coverage.gapSymbolCount)),
  ]);
}

function buildLagSection(args: BuildStatusTextArgs): string {
  const { lag } = args;

  if (args.databaseErrorText !== null || args.coverage === null) {
    return "";
  }

  if (lag === null) {
    return `${bold("Data lag")}\n${escapeText(`No rows in the last ${String(LAG_LOOKBACK_MINUTE_COUNT)} min`)}`;
  }

  return buildSection("Data lag", [
    buildKeyValueLine("Median", formatDuration(lag.medianLagMs)),
    buildKeyValueLine("Worst", formatDuration(lag.maxLagMs)),
  ]);
}

function buildPeakLoadText(args: BuildStatusTextArgs): string {
  const usedWeightList = args.snapshotList.flatMap((snapshot) =>
    Object.values(snapshot.request.maxUsedWeightByAddress),
  );

  if (usedWeightList.length === 0) {
    return UNAVAILABLE_TEXT;
  }

  const percent = Math.round((Math.max(...usedWeightList) / EXCHANGE_WEIGHT_LIMIT) * 100);

  return `${String(percent)}% of ${String(EXCHANGE_WEIGHT_LIMIT)}`;
}

function buildRequestSection(args: BuildStatusTextArgs, addressList: string[]): string {
  const snapshotCount = args.snapshotList.length;

  if (snapshotCount === 0) {
    return `${bold("Requests per minute")}\n${escapeText("No minute summaries yet")}`;
  }

  const totalByAddress = sumCountByAddress(args);
  const addressLineList = addressList.map((sourceAddress, index) =>
    buildKeyValueLine(`Address ${String(index + 1)}`, Math.round((totalByAddress[sourceAddress] ?? 0) / snapshotCount)),
  );
  const requestCount = args.snapshotList.reduce((sum, snapshot) => sum + snapshot.request.count, 0);

  return buildSection(`Requests per minute · avg of ${String(snapshotCount)} min`, [
    ...addressLineList,
    buildKeyValueLine("Total", Math.round(requestCount / snapshotCount)),
    buildKeyValueLine("Peak load", buildPeakLoadText(args)),
  ]);
}

function buildPausedText(args: BuildStatusTextArgs, addressList: string[]): string {
  const lastSnapshot = args.snapshotList[args.snapshotList.length - 1];
  const pausedAddressList = lastSnapshot?.context.pausedAddressList ?? [];
  const pausedLabelList = addressList
    .map((sourceAddress, index) => ({ sourceAddress, label: `#${String(index + 1)}` }))
    .filter((entry) => pausedAddressList.includes(entry.sourceAddress))
    .map((entry) => entry.label);

  if (pausedLabelList.length === 0) {
    return NONE_TEXT;
  }

  return markValue(pausedLabelList.join(", "), true);
}

function buildHealthSection(args: BuildStatusTextArgs, addressList: string[]): string {
  if (args.snapshotList.length === 0) {
    return buildSection("Health", [
      buildKeyValueLine("Paused addresses", UNAVAILABLE_TEXT),
      buildKeyValueLine("Exchange errors", UNAVAILABLE_TEXT),
      buildKeyValueLine("Write failures", UNAVAILABLE_TEXT),
    ]);
  }

  const writeFailureCount = args.snapshotList.reduce((sum, snapshot) => sum + snapshot.write.failureCount, 0);

  return buildSection("Health", [
    buildKeyValueLine("Paused addresses", buildPausedText(args, addressList)),
    buildKeyValueLine("Exchange errors", markCount(countExchangeErrors(args))),
    buildKeyValueLine("Write failures", markCount(writeFailureCount)),
  ]);
}

function buildStatusText(args: BuildStatusTextArgs): string {
  const addressList = orderAddressList(args);

  return joinSectionList([
    buildHeaderSection(args),
    buildProblemSection(args),
    buildAppSection(args),
    buildCoinsSection(args),
    buildLagSection(args),
    buildRequestSection(args, addressList),
    buildHealthSection(args, addressList),
  ]);
}

export { buildStatusText };
