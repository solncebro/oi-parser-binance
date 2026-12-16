import postgres from "postgres";

import type {
  CreateKlineRetentionStoreArgs,
  DeleteRowsBeforeArgs,
  KlineRetentionStore,
  StoredSymbolRowRaw,
} from "./klineRetentionStore.types.js";

const MAX_CONNECTION_COUNT = 1;
const CONNECT_TIMEOUT_SECONDS = 10;
const STATEMENT_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_SECONDS = 5;
const APPLICATION_NAME = "oi-parser-binance-retention";

function createKlineRetentionStore(args: CreateKlineRetentionStoreArgs): KlineRetentionStore {
  const sql = postgres(args.databaseUrl, {
    max: MAX_CONNECTION_COUNT,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    connection: {
      application_name: APPLICATION_NAME,
      statement_timeout: STATEMENT_TIMEOUT_MS,
    },
    onnotice: false,
  });

  async function readSymbolList(): Promise<string[]> {
    const rowList = await sql<StoredSymbolRowRaw[]>`
      WITH RECURSIVE stored_symbol AS (
        (
          SELECT symbol
          FROM open_interest_history_1m
          WHERE exchange = 'Binance' AND "interval" = '1m'
          ORDER BY symbol
          LIMIT 1
        )
        UNION ALL
        SELECT (
          SELECT history.symbol
          FROM open_interest_history_1m AS history
          WHERE history.exchange = 'Binance' AND history."interval" = '1m' AND history.symbol > stored_symbol.symbol
          ORDER BY history.symbol
          LIMIT 1
        )
        FROM stored_symbol
        WHERE stored_symbol.symbol IS NOT NULL
      )
      SELECT symbol FROM stored_symbol WHERE symbol IS NOT NULL
    `;

    return rowList.map((row) => row.symbol);
  }

  async function deleteRowsBefore(deleteArgs: DeleteRowsBeforeArgs): Promise<number> {
    const result = await sql`
      DELETE FROM open_interest_history_1m
      WHERE exchange = 'Binance'
        AND symbol = ${deleteArgs.symbol}
        AND "interval" = '1m'
        AND "time" < ${deleteArgs.beforeTimeMs}::bigint
    `;

    return result.count;
  }

  async function close(): Promise<void> {
    await sql.end({ timeout: CLOSE_TIMEOUT_SECONDS });
  }

  return { readSymbolList, deleteRowsBefore, close };
}

export { createKlineRetentionStore };
