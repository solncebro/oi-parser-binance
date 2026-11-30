import postgres from "postgres";

import { MINUTE_MS } from "../shared/time.js";
import type {
  CreateDataLagQueryArgs,
  DataLagQuery,
  LatestRowTimeRowRaw,
  ServerTimeRowRaw,
} from "./dataLagQuery.types.js";
import type { LatestRowTimes } from "./dataLagMonitor.types.js";

const MAX_CONNECTION_COUNT = 1;
const CONNECT_TIMEOUT_SECONDS = 10;
const STATEMENT_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_SECONDS = 5;
const APPLICATION_NAME = "oi-parser-binance-data-lag";
const LOOKBACK_MS = 10 * MINUTE_MS;

function createDataLagQuery(args: CreateDataLagQueryArgs): DataLagQuery {
  const sql = postgres(args.databaseUrl, {
    max: MAX_CONNECTION_COUNT,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    connection: {
      application_name: APPLICATION_NAME,
      statement_timeout: STATEMENT_TIMEOUT_MS,
    },
    onnotice: false,
  });

  async function readServerTimeMs(): Promise<number> {
    const rowList = await sql<ServerTimeRowRaw[]>`SELECT (extract(epoch FROM now()) * 1000)::bigint AS "serverTimeMs"`;
    const row = rowList[0];

    if (row === undefined) {
      throw new Error("The database returned no server time");
    }

    return Number(row.serverTimeMs);
  }

  async function readLatestRowTimeList(): Promise<LatestRowTimes> {
    const serverNowMs = await readServerTimeMs();
    const rowList = await sql<LatestRowTimeRowRaw[]>`
      SELECT symbol, max("time")::text AS "lastTime"
      FROM open_interest_history_1m
      WHERE "time" >= ${serverNowMs - LOOKBACK_MS}::bigint
      GROUP BY symbol
    `;

    return {
      serverNowMs,
      rowList: rowList.map((row) => ({ symbol: row.symbol, lastTimeMs: Number(row.lastTime) })),
    };
  }

  async function close(): Promise<void> {
    await sql.end({ timeout: CLOSE_TIMEOUT_SECONDS });
  }

  return { readLatestRowTimeList, close };
}

export { createDataLagQuery };
