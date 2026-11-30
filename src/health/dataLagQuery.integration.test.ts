import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startPostgresContainer } from "../database/postgresContainer.testHelper.js";
import type { ConnectionCountRow, StartedPostgres } from "../database/postgresContainer.types.js";
import { createDataLagQuery } from "./dataLagQuery.js";
import type { DataLagQuery, ServerTimeRowRaw } from "./dataLagQuery.types.js";

const MINUTE_MS = 60_000;
const APPLICATION_NAME = "oi-parser-binance-data-lag";

describe("data lag query on a real PostgreSQL", () => {
  let postgresInstance: StartedPostgres;
  let writer: postgres.Sql;
  let query: DataLagQuery | null = null;

  function getQuery(): DataLagQuery {
    if (query === null) {
      throw new Error("The data lag query is not created");
    }

    return query;
  }

  async function insertRowList(symbol: string, firstTimeMs: number, lastTimeMs: number): Promise<void> {
    await writer`
      INSERT INTO open_interest_history (exchange, symbol, "interval", "time", "open", high, low, "close")
      SELECT 'Binance', ${symbol}::text, '1m', rowTime, 1, 1, 1, 1
      FROM generate_series(${firstTimeMs}::bigint, ${lastTimeMs}::bigint, 60000) AS rowTime
    `;
  }

  async function readServerTimeMs(): Promise<number> {
    const [row] = await writer<ServerTimeRowRaw[]>`SELECT (extract(epoch FROM now()) * 1000)::bigint AS "serverTimeMs"`;

    return Number(row?.serverTimeMs);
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
    query = createDataLagQuery({ databaseUrl: postgresInstance.databaseUrl });
  });

  afterEach(async () => {
    await query?.close();
    query = null;
  });

  it("returns the last row time of each coin that has a row in the last ten minutes of the database clock", async () => {
    const serverNowMs = await readServerTimeMs();
    const recentTimeMs = serverNowMs - 2 * MINUTE_MS;
    const staleTimeMs = serverNowMs - 8 * MINUTE_MS;
    const oldTimeMs = serverNowMs - 30 * MINUTE_MS;

    await insertRowList("RECENTUSDT", recentTimeMs - 3 * MINUTE_MS, recentTimeMs);
    await insertRowList("STALEUSDT", staleTimeMs - 3 * MINUTE_MS, staleTimeMs);
    await insertRowList("OLDUSDT", oldTimeMs - 3 * MINUTE_MS, oldTimeMs);

    const beforeMs = await readServerTimeMs();
    const latestRowTimes = await getQuery().readLatestRowTimeList();
    const afterMs = await readServerTimeMs();

    expect(latestRowTimes.rowList.toSorted((left, right) => left.symbol.localeCompare(right.symbol))).toEqual([
      { symbol: "RECENTUSDT", lastTimeMs: recentTimeMs },
      { symbol: "STALEUSDT", lastTimeMs: staleTimeMs },
    ]);
    expect(latestRowTimes.serverNowMs).toBeGreaterThanOrEqual(beforeMs);
    expect(latestRowTimes.serverNowMs).toBeLessThanOrEqual(afterMs);
  });

  it("returns an empty list for an empty table", async () => {
    const latestRowTimes = await getQuery().readLatestRowTimeList();

    expect(latestRowTimes.rowList).toEqual([]);
    expect(latestRowTimes.serverNowMs).toBeGreaterThan(0);
  });

  it("uses a single connection of its own and closes it", async () => {
    await getQuery().readLatestRowTimeList();
    await getQuery().readLatestRowTimeList();

    expect(await countConnections()).toBe(1);

    await getQuery().close();

    expect(await countConnections()).toBe(0);
  });
});
