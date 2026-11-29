interface StartedPostgres {
  databaseUrl: string;
  stop(): Promise<void>;
}

interface DbmateFailure {
  message: string;
  stdout?: string;
  stderr?: string;
}

interface KlineRow {
  exchange: string;
  symbol: string;
  interval: string;
  time: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  openUsd: number | null;
  highUsd: number | null;
  lowUsd: number | null;
  closeUsd: number | null;
}

interface ReloptionsRow {
  reloptions: string[] | null;
}

interface ConnectionCountRow {
  connectionCount: number;
}

interface RowCountRow {
  rowCount: number;
}

export type { ConnectionCountRow, DbmateFailure, KlineRow, ReloptionsRow, RowCountRow, StartedPostgres };
