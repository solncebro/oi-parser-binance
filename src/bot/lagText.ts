import { formatDuration } from "./botFormat.js";
import {
  WARNING_MARK,
  bold,
  buildCoinLine,
  buildHeaderLineList,
  buildKeyValueLine,
  buildMonoBlock,
  escapeText,
  fitText,
  italic,
  joinSectionList,
  limitFreeText,
} from "./botMarkup.js";
import { LAG_LOOKBACK_MINUTE_COUNT } from "./coverageAnalysis.js";
import type { BuildLagBodyArgs, BuildLagTextArgs } from "./lagText.types.js";

const LAG_LINE_LIMIT = 15;
const BASE_TITLE = "LAG";
const FULL_TITLE = "LAG — age of the newest row";
const FOOTER_LINE_LIST = ["Quiet coins lag normally.", "A row appears only when the exchange updates the value."];

function buildSummarySection(args: BuildLagBodyArgs): string {
  const { lag } = args;
  const lineList = [
    buildKeyValueLine("Median", formatDuration(lag.medianLagMs)),
    buildKeyValueLine("Worst", formatDuration(lag.maxLagMs)),
    buildKeyValueLine("Behind > 5 min", `${String(lag.behindSymbolCount)} of ${String(lag.symbolCount)}`),
  ];

  return `${bold("Summary")}\n${buildMonoBlock(lineList)}`;
}

function buildTableSection(args: BuildLagBodyArgs): string {
  const lineList = [buildCoinLine("Coin", "Row age")];

  for (const entry of args.lag.lagList.slice(0, args.shownCount)) {
    lineList.push(buildCoinLine(entry.symbol, formatDuration(entry.lagMs)));
  }

  return buildMonoBlock(lineList);
}

function buildLagBody(args: BuildLagBodyArgs): string {
  const shownCount = Math.min(args.shownCount, args.lag.lagList.length);
  const shownLine = escapeText(`Shown ${String(shownCount)} of ${String(args.lag.lagList.length)}, worst first`);
  const footer = FOOTER_LINE_LIST.map((line) => italic(line)).join("\n");

  return joinSectionList([buildSummarySection(args), buildTableSection(args), shownLine, footer]);
}

function buildLagText(args: BuildLagTextArgs): string {
  const { lag } = args;

  if (args.databaseErrorText !== null) {
    const errorLine = escapeText(`Database unavailable: ${limitFreeText(args.databaseErrorText)}`);
    const headerLineList = buildHeaderLineList({ icon: WARNING_MARK, title: BASE_TITLE, nowMs: args.nowMs });

    return joinSectionList([headerLineList.join("\n"), errorLine]);
  }

  if (lag === null) {
    const headerLineList = buildHeaderLineList({ icon: WARNING_MARK, title: FULL_TITLE, nowMs: args.nowMs });
    const emptyLine = escapeText(`No rows in the last ${String(LAG_LOOKBACK_MINUTE_COUNT)} min`);

    return joinSectionList([headerLineList.join("\n"), emptyLine]);
  }

  const headerLineList = buildHeaderLineList({ icon: "⏱", title: FULL_TITLE, nowMs: args.nowMs });

  return fitText(
    (shownCount) => joinSectionList([headerLineList.join("\n"), buildLagBody({ lag, shownCount })]),
    Math.min(LAG_LINE_LIMIT, lag.lagList.length),
  );
}

export { buildLagText };
