interface CreateBotDatabaseArgs {
  databaseUrl: string;
}

interface ReadCoverageArgs {
  windowStartMs: number;
  windowEndMs: number;
  lastMinuteStartMs: number;
}

interface CoverageRows {
  minuteCountBySymbol: Record<string, number>;
  lastMinuteSymbolCount: number;
}

interface BotDatabase {
  readServerTimeMs(): Promise<number>;
  readCoverage(args: ReadCoverageArgs): Promise<CoverageRows>;
  readLastTimeBySymbol(fromMs: number): Promise<Record<string, number>>;
  close(): Promise<void>;
}

interface ServerTimeRowRaw {
  serverTimeMs: string;
}

interface MinuteCountRowRaw {
  symbol: string;
  minuteCount: number;
  hasLastMinute: boolean;
}

interface LastTimeRowRaw {
  symbol: string;
  lastTime: string;
}

export type {
  BotDatabase,
  CoverageRows,
  CreateBotDatabaseArgs,
  LastTimeRowRaw,
  MinuteCountRowRaw,
  ReadCoverageArgs,
  ServerTimeRowRaw,
};
