import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createKlineRetentionStore } from "./klineRetentionStore.js";
import type { KlineRetentionStore } from "./klineRetentionStore.types.js";
import type { QueryPlanRow, StoredTimeRow } from "./klineRetentionStore.testHelper.types.js";
import { startPostgresContainer } from "./postgresContainer.testHelper.js";
import type { ConnectionCountRow, RowCountRow, StartedPostgres } from "./postgresContainer.types.js";

const MINUTE_MS = 60_000;
const APPLICATION_NAME = "oi-parser-binance-retention";
const CUTOFF_TIME_MS = Date.UTC(2026, 10, 30, 12, 0, 0, 0);
const PLAN_SYMBOL_COUNT = 100;
const PLAN_MINUTE_COUNT = 2000;
const PRIMARY_KEY_NAME = "open_interest_history_1m_pkey";

describe("kline retention store on a real PostgreSQL", () => {
  let postgresInstance: StartedPostgres;
  let writer: postgres.Sql;
  let store: KlineRetentionStore | null = null;

  function getStore(): KlineRetentionStore {
    if (store === null) {
      throw new Error("The retention store is not created");
    }

    return store;
  }

  async function insertRowList(exchange: string, symbol: string, timeMsList: number[]): Promise<void> {
    await writer`
      INSERT INTO open_interest_history (exchange, symbol, "interval", "time", "open", high, low, "close")
      SELECT ${exchange}::text, ${symbol}::text, '1m', rowTime, 1, 1, 1, 1
      FROM unnest(${timeMsList}::bigint[]) AS rowTime
    `;
  }

  async function countRowList(symbol: string): Promise<number> {
    const [row] = await writer<RowCountRow[]>`
      SELECT count(*)::int AS "rowCount" FROM open_interest_history_1m WHERE symbol = ${symbol}
    `;

    return row?.rowCount ?? 0;
  }

  async function listTimeList(symbol: string): Promise<number[]> {
    const rowList = await writer<StoredTimeRow[]>`
      SELECT "time"::text AS time FROM open_interest_history_1m WHERE symbol = ${symbol} ORDER BY "time"
    `;

    return rowList.map((row) => Number(row.time));
  }

  async function countConnections(): Promise<number> {
    const [row] = await writer<ConnectionCountRow[]>`
      SELECT count(*)::int AS "connectionCount" FROM pg_stat_activity WHERE application_name = ${APPLICATION_NAME}
    `;

    return row?.connectionCount ?? 0;
  }

  beforeAll(async () => {
    postgresInstance = await startPostgresContainer();
    writer = postgres(postgresInstance.databaseUrl, { max: 1, onnotice: false });
  });

  afterAll(async () => {
    await writer.end({ timeout: 5 });
    await postgresInstance.stop();
  });

  beforeEach(async () => {
    await writer`TRUNCATE open_interest_history`;
    store = createKlineRetentionStore({ databaseUrl: postgresInstance.databaseUrl });
  });

  afterEach(async () => {
    await store?.close();
    store = null;
  });

  it("deletes the rows older than the border and keeps the row on the border and the newer ones", async () => {
    await insertRowList("Binance", "AAAUSDT", [
      CUTOFF_TIME_MS - 2 * MINUTE_MS,
      CUTOFF_TIME_MS - MINUTE_MS,
      CUTOFF_TIME_MS,
      CUTOFF_TIME_MS + MINUTE_MS,
    ]);

    const deletedRowCount = await getStore().deleteRowsBefore({ symbol: "AAAUSDT", beforeTimeMs: CUTOFF_TIME_MS });

    expect(deletedRowCount).toBe(2);
    expect(await listTimeList("AAAUSDT")).toEqual([CUTOFF_TIME_MS, CUTOFF_TIME_MS + MINUTE_MS]);
  });

  it("does not touch the rows of another coin or of another exchange", async () => {
    const oldTimeList = [CUTOFF_TIME_MS - 2 * MINUTE_MS, CUTOFF_TIME_MS - MINUTE_MS];

    await insertRowList("Binance", "AAAUSDT", oldTimeList);
    await insertRowList("Binance", "BBBUSDT", oldTimeList);
    await insertRowList("Bybit", "AAAUSDT", oldTimeList);

    await getStore().deleteRowsBefore({ symbol: "AAAUSDT", beforeTimeMs: CUTOFF_TIME_MS });

    expect(await countRowList("BBBUSDT")).toBe(2);

    const [bybitRow] = await writer<RowCountRow[]>`
      SELECT count(*)::int AS "rowCount" FROM open_interest_history_1m WHERE exchange = 'Bybit'
    `;
    const [binanceRow] = await writer<RowCountRow[]>`
      SELECT count(*)::int AS "rowCount" FROM open_interest_history_1m WHERE exchange = 'Binance' AND symbol = 'AAAUSDT'
    `;

    expect(bybitRow?.rowCount).toBe(2);
    expect(binanceRow?.rowCount).toBe(0);
  });

  it("returns the number of deleted rows", async () => {
    const oldTimeList = Array.from({ length: 25 }, (_value, index) => CUTOFF_TIME_MS - (index + 1) * MINUTE_MS);

    await insertRowList("Binance", "AAAUSDT", [...oldTimeList, CUTOFF_TIME_MS]);

    expect(await getStore().deleteRowsBefore({ symbol: "AAAUSDT", beforeTimeMs: CUTOFF_TIME_MS })).toBe(25);
    expect(await getStore().deleteRowsBefore({ symbol: "AAAUSDT", beforeTimeMs: CUTOFF_TIME_MS })).toBe(0);
    expect(await getStore().deleteRowsBefore({ symbol: "MISSINGUSDT", beforeTimeMs: CUTOFF_TIME_MS })).toBe(0);
  });

  it("lists every coin of the table, including a coin with a non-Latin name", async () => {
    const symbolList = ["BTCUSDT", "AAAUSDT", "哈基米USDT", "1000PEPEUSDT", "ZZZUSDT"];

    for (const symbol of symbolList) {
      await insertRowList("Binance", symbol, [CUTOFF_TIME_MS, CUTOFF_TIME_MS + MINUTE_MS]);
    }

    await insertRowList("Bybit", "ONLYBYBITUSDT", [CUTOFF_TIME_MS]);

    const storedSymbolList = await getStore().readSymbolList();

    expect(storedSymbolList.toSorted()).toEqual(symbolList.toSorted());
    expect(new Set(storedSymbolList).size).toBe(symbolList.length);
  });

  it("returns an empty list for an empty table", async () => {
    expect(await getStore().readSymbolList()).toEqual([]);
  });

  it("drops a coin that had only old rows from the list once they are deleted", async () => {
    await insertRowList("Binance", "OLDONLYUSDT", [CUTOFF_TIME_MS - 2 * MINUTE_MS, CUTOFF_TIME_MS - MINUTE_MS]);
    await insertRowList("Binance", "FRESHUSDT", [CUTOFF_TIME_MS - MINUTE_MS, CUTOFF_TIME_MS]);

    expect((await getStore().readSymbolList()).toSorted()).toEqual(["FRESHUSDT", "OLDONLYUSDT"]);

    await getStore().deleteRowsBefore({ symbol: "OLDONLYUSDT", beforeTimeMs: CUTOFF_TIME_MS });
    await getStore().deleteRowsBefore({ symbol: "FRESHUSDT", beforeTimeMs: CUTOFF_TIME_MS });

    expect(await getStore().readSymbolList()).toEqual(["FRESHUSDT"]);
  });

  it("uses a single connection of its own and closes it", async () => {
    await getStore().readSymbolList();
    await getStore().deleteRowsBefore({ symbol: "AAAUSDT", beforeTimeMs: CUTOFF_TIME_MS });

    expect(await countConnections()).toBe(1);

    await getStore().close();

    expect(await countConnections()).toBe(0);
  });

  it("plans the deletion of one coin through the primary key without a sequential scan", async () => {
    await writer`
      INSERT INTO open_interest_history (exchange, symbol, "interval", "time", "open", high, low, "close")
      SELECT 'Binance', 'S' || lpad(symbolNumber::text, 3, '0') || 'USDT', '1m', rowTime, 1, 1, 1, 1
      FROM generate_series(1, ${PLAN_SYMBOL_COUNT}) AS symbolNumber,
        generate_series(${CUTOFF_TIME_MS - (PLAN_MINUTE_COUNT / 2) * MINUTE_MS}::bigint,
          ${CUTOFF_TIME_MS + (PLAN_MINUTE_COUNT / 2 - 1) * MINUTE_MS}::bigint, 60000) AS rowTime
    `;
    await writer`ANALYZE open_interest_history_1m`;

    const planRowList = await writer<QueryPlanRow[]>`
      EXPLAIN DELETE FROM open_interest_history_1m
      WHERE exchange = 'Binance'
        AND symbol = ${"S050USDT"}
        AND "interval" = '1m'
        AND "time" < ${CUTOFF_TIME_MS}::bigint
    `;
    const planText = planRowList.map((row) => row["QUERY PLAN"]).join("\n");

    expect(planText).toContain(PRIMARY_KEY_NAME);
    expect(planText).not.toContain("Seq Scan");
    expect(await getStore().deleteRowsBefore({ symbol: "S050USDT", beforeTimeMs: CUTOFF_TIME_MS })).toBe(
      PLAN_MINUTE_COUNT / 2,
    );
    expect(await countRowList("S049USDT")).toBe(PLAN_MINUTE_COUNT);
  });
});
