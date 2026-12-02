import type { ActiveProblem, ProblemEvent } from "./bot.types.js";
import { formatDuration, formatUtcDayClock } from "./botFormat.js";
import {
  bold,
  buildHeaderLineList,
  buildQuoteBlock,
  escapeText,
  fitText,
  joinSectionList,
  limitFreeText,
} from "./botMarkup.js";
import type {
  BuildEventSectionArgs,
  BuildProblemSectionListArgs,
  BuildProblemsBodyArgs,
  BuildProblemsTextArgs,
} from "./problemsText.types.js";

const EVENT_LINE_LIMIT = 10;
const ACTIVE_ICON = "🔴";
const NONE_ACTIVE_ICON = "🟢";
const RESOLVED_ICON = "✅";
const RAISED_ICON = "🔴";

function buildEventLine(event: ProblemEvent): string {
  const dayClock = formatUtcDayClock(event.atMs);

  if (event.kind === "resolved") {
    const durationText = event.durationMs === null ? "" : `, lasted ${formatDuration(event.durationMs)}`;

    return escapeText(`${dayClock} ${RESOLVED_ICON} ${event.title} — resolved${durationText}`);
  }

  return escapeText(`${dayClock} ${RAISED_ICON} ${event.title} — raised`);
}

function buildProblemSection(problem: ActiveProblem, index: number, nowMs: number): string {
  const sinceLine = `since ${formatUtcDayClock(problem.sinceMs)} UTC · ${formatDuration(nowMs - problem.sinceMs)}`;

  return [
    bold(`${String(index + 1)}. ${problem.title}`),
    buildQuoteBlock([sinceLine, limitFreeText(problem.text)]),
  ].join("\n");
}

function buildProblemSectionList(args: BuildProblemSectionListArgs): string[] {
  const { activeProblemList, nowMs, shownCount } = args;
  const sectionList = activeProblemList
    .slice(0, shownCount)
    .map((problem, index) => buildProblemSection(problem, index, nowMs));
  const hiddenCount = activeProblemList.length - sectionList.length;

  if (hiddenCount > 0) {
    sectionList.push(escapeText(`…and ${String(hiddenCount)} more`));
  }

  return sectionList;
}

function buildEventSection(args: BuildEventSectionArgs): string {
  const titleLine = bold("Recent events");

  if (args.eventList.length === 0) {
    return `${titleLine}\n${escapeText("No events since the start.")}`;
  }

  return [titleLine, ...args.eventList.slice(0, args.shownCount).map(buildEventLine)].join("\n");
}

function buildProblemsBody(args: BuildProblemsBodyArgs): string {
  const { activeProblemList, eventList, nowMs, shownCount } = args;
  const isActive = activeProblemList.length > 0;
  const title = isActive ? `PROBLEMS — ${String(activeProblemList.length)} active` : "PROBLEMS — none active";
  const headerLineList = buildHeaderLineList({ icon: isActive ? ACTIVE_ICON : NONE_ACTIVE_ICON, title, nowMs });

  return joinSectionList([
    headerLineList.join("\n"),
    ...buildProblemSectionList({ nowMs, activeProblemList, shownCount }),
    buildEventSection({ eventList, shownCount }),
  ]);
}

function buildProblemsText(args: BuildProblemsTextArgs): string {
  const eventList = [...args.eventList].sort((left, right) => right.atMs - left.atMs).slice(0, EVENT_LINE_LIMIT);

  return fitText(
    (shownCount) =>
      buildProblemsBody({ nowMs: args.nowMs, activeProblemList: args.activeProblemList, eventList, shownCount }),
    Math.max(args.activeProblemList.length, eventList.length),
  );
}

export { buildProblemsText };
