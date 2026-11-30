import type { LatestRowTimes } from "./dataLagMonitor.types.js";

interface CreateDataLagQueryArgs {
  databaseUrl: string;
}

interface DataLagQuery {
  readLatestRowTimeList(): Promise<LatestRowTimes>;
  close(): Promise<void>;
}

interface LatestRowTimeRowRaw {
  symbol: string;
  lastTime: string;
}

interface ServerTimeRowRaw {
  serverTimeMs: string;
}

export type { CreateDataLagQueryArgs, DataLagQuery, LatestRowTimeRowRaw, ServerTimeRowRaw };
