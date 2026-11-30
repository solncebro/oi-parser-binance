import postgres from "postgres";

import type {
  BotDatabase,
  CoverageRows,
  CreateBotDatabaseArgs,
  LastTimeRowRaw,
  MinuteCountRowRaw,
  ReadCoverageArgs,
  ServerTimeRowRaw,
} from "./botDatabase.types.js";

const MAX_CONNECTION_COUNT = 1;
const CONNECT_TIMEOUT_SECONDS = 10;
const STATEMENT_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_SECONDS = 5;
const APPLICATION_NAME = "oi-parser-binance-bot";

function createReadOnlySql(databaseUrl: string): postgres.Sql {
  return postgres(databaseUrl, {
    max: MAX_CONNECTION_COUNT,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    connection: {
      application_name: APPLICATION_NAME,
      statement_timeout: STATEMENT_TIMEOUT_MS,
      default_transaction_read_only: true,
    },
    onnotice: false,
  });
}

function createBotDatabase(args: CreateBotDatabaseArgs): BotDatabase {
  const sql = createReadOnlySql(args.databaseUrl);

  async function readServerTimeMs(): Promise<number> {
    const rowList = await sql<ServerTimeRowRaw[]>`SELECT (extract(epoch FROM now()) * 1000)::bigint AS "serverTimeMs"`;
    const row = rowList[0];

    if (row === undefined) {
      throw new Error("The database returned no server time");
    }

    return Number(row.serverTimeMs);
  }

  async function readCoverage(readArgs: ReadCoverageArgs): Promise<CoverageRows> {
    const rowList = await sql<MinuteCountRowRaw[]>`
      SELECT
        symbol,
        count(*)::int AS "minuteCount",
        bool_or("time" = ${readArgs.lastMinuteStartMs}::bigint) AS "hasLastMinute"
      FROM open_interest_history_1m
      WHERE "time" >= ${readArgs.windowStartMs}::bigint AND "time" < ${readArgs.windowEndMs}::bigint
      GROUP BY symbol
    `;

    return {
      minuteCountBySymbol: Object.fromEntries(rowList.map((row) => [row.symbol, row.minuteCount])),
      lastMinuteSymbolCount: rowList.filter((row) => row.hasLastMinute).length,
    };
  }

  async function readLastTimeBySymbol(fromMs: number): Promise<Record<string, number>> {
    const rowList = await sql<LastTimeRowRaw[]>`
      SELECT symbol, max("time")::text AS "lastTime"
      FROM open_interest_history_1m
      WHERE "time" >= ${fromMs}::bigint
      GROUP BY symbol
    `;

    return Object.fromEntries(rowList.map((row) => [row.symbol, Number(row.lastTime)]));
  }

  async function close(): Promise<void> {
    await sql.end({ timeout: CLOSE_TIMEOUT_SECONDS });
  }

  return { readServerTimeMs, readCoverage, readLastTimeBySymbol, close };
}

export { createBotDatabase, createReadOnlySql };
