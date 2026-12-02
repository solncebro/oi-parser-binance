import { pluralize } from "./botFormat.js";
import {
  WARNING_MARK,
  bold,
  buildCoinLine,
  buildHeaderLineList,
  buildKeyValueLine,
  buildMonoBlock,
  escapeText,
  fitText,
  joinSectionList,
  limitFreeText,
} from "./botMarkup.js";
import { GAP_WINDOW_MINUTE_COUNT } from "./coverageAnalysis.js";
import type {
  BuildGapsBodyArgs,
  BuildGapsTextArgs,
  BuildGapsTitleArgs,
  BuildNoGapsLineArgs,
} from "./gapsText.types.js";

const GAP_LINE_LIMIT = 20;
const BASE_TITLE = "GAPS";
const NOT_AVAILABLE_TEXT = "n/a";
const NO_DATA_TEXT = "Not enough data yet: the first full minute since the start has not ended.";
const HAVE_COLUMN_WIDTH = 5;
const MISSING_COLUMN_WIDTH = 9;

function buildWindowTitle(args: BuildGapsTitleArgs): string {
  if (args.expectedMinuteCount > 0 && args.expectedMinuteCount < GAP_WINDOW_MINUTE_COUNT) {
    return `${BASE_TITLE} — last ${String(args.expectedMinuteCount)} min (since the start)`;
  }

  return `${BASE_TITLE} — last ${String(GAP_WINDOW_MINUTE_COUNT)} min`;
}

function buildSummarySection(args: BuildGapsBodyArgs): string {
  const { coverage } = args;
  const lineList = [
    buildKeyValueLine("Coins with gaps", `${String(coverage.gapSymbolCount)} of ${String(coverage.symbolCount)}`),
    buildKeyValueLine("Minutes missing", coverage.totalMissingMinuteCount),
  ];

  if (coverage.unknownSymbolCount > 0) {
    lineList.push(buildKeyValueLine("No rows at all", pluralize(coverage.unknownSymbolCount, "coin")));
  }

  return `${bold("Summary")}\n${buildMonoBlock(lineList)}`;
}

function buildTableSection(args: BuildGapsBodyArgs): string {
  const { coverage, expectedMinuteCount, shownCount } = args;
  const lineList = [
    buildCoinLine("Coin", "Have".padStart(HAVE_COLUMN_WIDTH) + "Missing".padStart(MISSING_COLUMN_WIDTH)),
  ];

  for (const gap of coverage.gapList.slice(0, shownCount)) {
    const haveText = `${String(gap.presentMinuteCount)}/${String(expectedMinuteCount)}`;

    lineList.push(
      buildCoinLine(
        gap.symbol,
        haveText.padStart(HAVE_COLUMN_WIDTH) + String(gap.missingMinuteCount).padStart(MISSING_COLUMN_WIDTH),
      ),
    );
  }

  return buildMonoBlock(lineList);
}

function buildGapsBody(args: BuildGapsBodyArgs): string {
  const shownCount = Math.min(args.shownCount, args.coverage.gapList.length);
  const shownLine = escapeText(`Shown ${String(shownCount)} of ${String(args.coverage.gapList.length)}, worst first`);

  return joinSectionList([buildSummarySection(args), buildTableSection(args), shownLine]);
}

function buildNoGapsLine(args: BuildNoGapsLineArgs): string {
  const symbolText = pluralize(args.symbolCount, "coin");
  const minuteText = pluralize(args.expectedMinuteCount, "minute");

  return escapeText(`No gaps: all ${symbolText} have all ${minuteText}.`);
}

function buildGapsText(args: BuildGapsTextArgs): string {
  const { coverage } = args;

  if (args.databaseErrorText !== null || coverage === null) {
    const errorLine = escapeText(
      `Database unavailable: ${limitFreeText(args.databaseErrorText ?? NOT_AVAILABLE_TEXT)}`,
    );
    const headerLineList = buildHeaderLineList({ icon: WARNING_MARK, title: BASE_TITLE, nowMs: args.nowMs });

    return joinSectionList([headerLineList.join("\n"), errorLine]);
  }

  const title = buildWindowTitle({ expectedMinuteCount: args.expectedMinuteCount });

  if (args.expectedMinuteCount === 0) {
    const headerLineList = buildHeaderLineList({ icon: "⏳", title, nowMs: args.nowMs });

    return joinSectionList([headerLineList.join("\n"), escapeText(NO_DATA_TEXT)]);
  }

  if (coverage.gapSymbolCount === 0) {
    const headerLineList = buildHeaderLineList({ icon: "🟢", title, nowMs: args.nowMs });
    const noGapsLine = buildNoGapsLine({
      symbolCount: coverage.symbolCount,
      expectedMinuteCount: args.expectedMinuteCount,
    });

    return joinSectionList([headerLineList.join("\n"), noGapsLine]);
  }

  const headerLineList = buildHeaderLineList({ icon: "🟡", title, nowMs: args.nowMs });

  return fitText(
    (shownCount) =>
      joinSectionList([
        headerLineList.join("\n"),
        buildGapsBody({ coverage, expectedMinuteCount: args.expectedMinuteCount, shownCount }),
      ]),
    Math.min(GAP_LINE_LIMIT, coverage.gapList.length),
  );
}

export { buildGapsText };
