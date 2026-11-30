import { getMinuteStart, MINUTE_MS } from "../shared/time.js";
import type {
  AnalyzeCoverageArgs,
  AnalyzeLagArgs,
  CoverageAnalysis,
  CoverageWindow,
  CoverageWindowArgs,
  LagAnalysis,
  SymbolGap,
  SymbolLag,
} from "./coverageAnalysis.types.js";

const GAP_WINDOW_MINUTE_COUNT = 60;
const LAG_LOOKBACK_MINUTE_COUNT = 60;
const BEHIND_LAG_MS = 5 * MINUTE_MS;

function roundUpToMinute(timestampMs: number): number {
  const minuteStartMs = getMinuteStart(timestampMs);

  return minuteStartMs === timestampMs ? timestampMs : minuteStartMs + MINUTE_MS;
}

function compareBySymbol(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

function computeCoverageWindow(args: CoverageWindowArgs): CoverageWindow {
  const endMs = getMinuteStart(args.serverTimeMs);
  const startMs = Math.max(endMs - GAP_WINDOW_MINUTE_COUNT * MINUTE_MS, roundUpToMinute(args.startedAtMs));

  return {
    startMs,
    endMs,
    lastMinuteStartMs: endMs - MINUTE_MS,
    expectedMinuteCount: Math.max(0, Math.floor((endMs - startMs) / MINUTE_MS)),
  };
}

function compareGaps(left: SymbolGap, right: SymbolGap): number {
  if (left.missingMinuteCount !== right.missingMinuteCount) {
    return right.missingMinuteCount - left.missingMinuteCount;
  }

  return compareBySymbol(left.symbol, right.symbol);
}

function analyzeCoverage(args: AnalyzeCoverageArgs): CoverageAnalysis {
  const entryList = Object.entries(args.minuteCountBySymbol);
  const gapList: SymbolGap[] = [];

  for (const [symbol, presentMinuteCount] of entryList) {
    const missingMinuteCount = Math.max(0, args.expectedMinuteCount - presentMinuteCount);

    if (missingMinuteCount > 0) {
      gapList.push({ symbol, presentMinuteCount, missingMinuteCount });
    }
  }

  gapList.sort(compareGaps);

  const unknownSymbolCount = Math.max(0, args.symbolCount - entryList.length);

  return {
    symbolCount: args.symbolCount,
    lastMinuteSymbolCount: args.lastMinuteSymbolCount,
    gapSymbolCount: gapList.length + unknownSymbolCount,
    unknownSymbolCount,
    totalMissingMinuteCount:
      gapList.reduce((sum, gap) => sum + gap.missingMinuteCount, 0) + unknownSymbolCount * args.expectedMinuteCount,
    gapList,
  };
}

function computeMedian(sortedValueList: number[]): number {
  const middleIndex = Math.floor(sortedValueList.length / 2);
  const upperValue = sortedValueList[middleIndex] ?? 0;

  if (sortedValueList.length % 2 === 1) {
    return upperValue;
  }

  return Math.round(((sortedValueList[middleIndex - 1] ?? 0) + upperValue) / 2);
}

function compareLags(left: SymbolLag, right: SymbolLag): number {
  if (left.lagMs !== right.lagMs) {
    return right.lagMs - left.lagMs;
  }

  return compareBySymbol(left.symbol, right.symbol);
}

function analyzeLag(args: AnalyzeLagArgs): LagAnalysis | null {
  const lagList: SymbolLag[] = Object.entries(args.lastTimeBySymbol).map(([symbol, lastTimeMs]) => ({
    symbol,
    lagMs: Math.max(0, args.serverTimeMs - lastTimeMs),
  }));

  if (lagList.length === 0) {
    return null;
  }

  lagList.sort(compareLags);

  return {
    symbolCount: lagList.length,
    medianLagMs: computeMedian(lagList.map((entry) => entry.lagMs).reverse()),
    maxLagMs: lagList[0]?.lagMs ?? 0,
    behindSymbolCount: lagList.filter((entry) => entry.lagMs > BEHIND_LAG_MS).length,
    lagList,
  };
}

export { analyzeCoverage, analyzeLag, computeCoverageWindow, GAP_WINDOW_MINUTE_COUNT, LAG_LOOKBACK_MINUTE_COUNT };
