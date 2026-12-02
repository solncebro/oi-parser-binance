interface CoverageWindowArgs {
  serverTimeMs: number;
  pollingStartedAtMs: number;
}

interface CoverageWindow {
  startMs: number;
  endMs: number;
  lastMinuteStartMs: number;
  expectedMinuteCount: number;
}

interface AnalyzeCoverageArgs {
  minuteCountBySymbol: Record<string, number>;
  lastMinuteSymbolCount: number;
  symbolList: string[];
  expectedMinuteCount: number;
}

interface SymbolGap {
  symbol: string;
  presentMinuteCount: number;
  missingMinuteCount: number;
}

interface CoverageAnalysis {
  symbolCount: number;
  lastMinuteSymbolCount: number;
  expectedMinuteCount: number;
  gapSymbolCount: number;
  unknownSymbolCount: number;
  totalMissingMinuteCount: number;
  gapList: SymbolGap[];
}

interface AnalyzeLagArgs {
  lastTimeBySymbol: Record<string, number>;
  symbolList: string[];
  serverTimeMs: number;
}

interface SymbolLag {
  symbol: string;
  lagMs: number;
}

interface LagAnalysis {
  symbolCount: number;
  medianLagMs: number;
  maxLagMs: number;
  behindSymbolCount: number;
  lagList: SymbolLag[];
}

export type {
  AnalyzeCoverageArgs,
  AnalyzeLagArgs,
  CoverageAnalysis,
  CoverageWindow,
  CoverageWindowArgs,
  LagAnalysis,
  SymbolGap,
  SymbolLag,
};
