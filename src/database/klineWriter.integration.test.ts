import { readdirSync } from "node:fs";

import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { KlineWriter, MinuteKlineChange } from "../shared/oiParser.types.js";
import { createKlineWriter } from "./klineWriter.js";
import type { TableNameRow } from "./klineWriter.types.js";
import { MIGRATIONS_DIR, runDbmate, startPostgresContainer } from "./postgresContainer.testHelper.js";
import type {
  ConnectionCountRow,
  KlineRow,
  ReloptionsRow,
  RowCountRow,
  StartedPostgres,
} from "./postgresContainer.types.js";

const KLINE_TIME = 1_795_850_100_000;
const MINUTE_MS = 60_000;
const MIGRATION_ARGUMENT_LIST = ["--migrations-dir", MIGRATIONS_DIR, "--no-dump-schema"];
const CHECK_VIOLATION_CODE = "23514";
const QUERY_CANCELED_CODE = "57014";
const APPLICATION_NAME = "oi-parser-binance";

function createChange(symbol: string, overrides: Partial<MinuteKlineChange>): MinuteKlineChange {
  return {
    symbol,
    time: KLINE_TIME,
    open: 100,
    high: 110,
    low: 90,
    close: 105,
    isCreationAllowed: true,
    ...overrides,
  };
}

function buildDatabaseUrl(databaseUrl: string, databaseName: string): string {
  const url = new URL(databaseUrl);
  url.pathname = `/${databaseName}`;

  return url.toString();
}

describe("kline writer on a real PostgreSQL", () => {
  let postgresInstance: StartedPostgres;
  let reader: postgres.Sql;
  let writer: KlineWriter;

  async function readRowList(): Promise<KlineRow[]> {
    return reader<KlineRow[]>`
      SELECT exchange, symbol, "interval", "time"::text AS "time", "open", high, low, "close",
        open_usd AS "openUsd", high_usd AS "highUsd", low_usd AS "lowUsd", close_usd AS "closeUsd"
      FROM open_interest_history
      ORDER BY symbol, "time"
    `;
  }

  async function createDatabase(databaseName: string): Promise<string> {
    await reader.unsafe(`CREATE DATABASE ${databaseName}`);

    return buildDatabaseUrl(postgresInstance.databaseUrl, databaseName);
  }

  beforeAll(async () => {
    postgresInstance = await startPostgresContainer();
    reader = postgres(postgresInstance.databaseUrl, { max: 1, onnotice: false });
    writer = createKlineWriter({ databaseUrl: postgresInstance.databaseUrl });
  });

  afterAll(async () => {
    await writer.close();
    await reader.end({ timeout: 5 });
    await postgresInstance.stop();
  });

  beforeEach(async () => {
    await reader`TRUNCATE open_interest_history`;
  });

  it("applies migrations so verifySchema passes, and rejects an empty database", async () => {
    await writer.verifySchema();

    const emptyDatabaseUrl = await createDatabase("empty_database");
    const emptyWriter = createKlineWriter({ databaseUrl: emptyDatabaseUrl });

    await expect(emptyWriter.verifySchema()).rejects.toThrow(
      "Table open_interest_history_1m is missing: run migrations",
    );

    await emptyWriter.close();
  });

  it("creates a row for a change with the right to create it", async () => {
    const result = await writer.writeChangeList([createChange("AAAUSDT", {})]);

    expect(result.upsertRowCount).toBe(1);
    expect(result.updateOnlyRowCount).toBe(0);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(await readRowList()).toEqual([
      {
        exchange: "Binance",
        symbol: "AAAUSDT",
        interval: "1m",
        time: String(KLINE_TIME),
        open: 100,
        high: 110,
        low: 90,
        close: 105,
        openUsd: null,
        highUsd: null,
        lowUsd: null,
        closeUsd: null,
      },
    ]);
  });

  it("keeps the open and moves high, low and close by the owner's rule on a second state", async () => {
    await writer.writeChangeList([createChange("AAAUSDT", {})]);
    await writer.writeChangeList([createChange("AAAUSDT", { open: 999, high: 120, low: 95, close: 108 })]);

    const [row] = await readRowList();

    expect(row).toMatchObject({ open: 100, high: 120, low: 90, close: 108 });

    await writer.writeChangeList([createChange("AAAUSDT", { open: 1, high: 100, low: 80, close: 97 })]);

    expect((await readRowList())[0]).toMatchObject({ open: 100, high: 120, low: 80, close: 97 });
  });

  it("does not create a row without the right to create it, and updates an existing one by the same rules", async () => {
    const absentResult = await writer.writeChangeList([createChange("AAAUSDT", { isCreationAllowed: false })]);

    expect(absentResult.updateOnlyRowCount).toBe(0);
    expect(await readRowList()).toEqual([]);

    await writer.writeChangeList([createChange("AAAUSDT", {})]);
    const presentResult = await writer.writeChangeList([
      createChange("AAAUSDT", { isCreationAllowed: false, open: 5, high: 130, low: 85, close: 111 }),
    ]);

    expect(presentResult.upsertRowCount).toBe(0);
    expect(presentResult.updateOnlyRowCount).toBe(1);
    expect((await readRowList())[0]).toMatchObject({ open: 100, high: 130, low: 85, close: 111 });
  });

  it("changes nothing and reports zero rows when the same batch is written again", async () => {
    await writer.writeChangeList([createChange("OLDUSDT", {})]);

    const batchList = [
      createChange("NEWUSDT", { high: 115, low: 92, close: 101 }),
      createChange("OLDUSDT", { isCreationAllowed: false, high: 125, low: 88, close: 103 }),
    ];

    const firstResult = await writer.writeChangeList(batchList);
    const contentAfterFirst = await readRowList();
    const secondResult = await writer.writeChangeList(batchList);

    expect(firstResult).toMatchObject({ upsertRowCount: 1, updateOnlyRowCount: 1 });
    expect(secondResult).toMatchObject({ upsertRowCount: 0, updateOnlyRowCount: 0 });
    expect(await readRowList()).toEqual(contentAfterFirst);
  });

  it("returns zeros and sends no query for an empty list", async () => {
    const result = await writer.writeChangeList([]);

    expect(result).toMatchObject({ upsertRowCount: 0, updateOnlyRowCount: 0 });
  });

  it("writes a batch larger than one chunk", async () => {
    const batchSize = 2500;
    const existingChangeList: MinuteKlineChange[] = [];
    const batchList: MinuteKlineChange[] = [];

    for (let index = 0; index < batchSize; index += 1) {
      const suffix = String(index).padStart(4, "0");
      existingChangeList.push(createChange(`OLD${suffix}USDT`, {}));
      batchList.push(createChange(`NEW${suffix}USDT`, { close: 200 }));
      batchList.push(createChange(`OLD${suffix}USDT`, { isCreationAllowed: false, high: 150, close: 200 }));
    }

    await writer.writeChangeList(existingChangeList);
    const result = await writer.writeChangeList(batchList);
    const rowList = await readRowList();

    expect(result).toMatchObject({ upsertRowCount: batchSize, updateOnlyRowCount: batchSize });
    expect(rowList).toHaveLength(batchSize * 2);
    expect(rowList.filter((row) => row.symbol.startsWith("NEW") && row.close === 200)).toHaveLength(batchSize);
    expect(rowList.filter((row) => row.symbol.startsWith("OLD") && row.close === 200 && row.high === 150)).toHaveLength(
      batchSize,
    );
  });

  it("keeps symbol names intact", async () => {
    const symbolList = ["币安人生USDT", "我踏马来了USDT", "龙虾USDT", "牛来USDT", "哈基米USDT", "O'TESTUSDT"];

    await writer.writeChangeList(symbolList.map((symbol) => createChange(symbol, {})));

    const storedSymbolList = (await readRowList()).map((row) => row.symbol);

    expect([...storedSymbolList].sort()).toEqual([...symbolList].sort());
  });

  it.each([
    ["negative", -1],
    ["infinite", Infinity],
    ["not a number", NaN],
  ])("rejects a %s value and creates no row", async (_name, badValue) => {
    await expect(writer.writeChangeList([createChange("BADUSDT", { high: badValue })])).rejects.toMatchObject({
      code: CHECK_VIOLATION_CODE,
    });

    expect(await readRowList()).toEqual([]);
  });

  it("reads the kline time back as the same number", async () => {
    await writer.writeChangeList([createChange("AAAUSDT", { time: 1_795_850_100_000 + MINUTE_MS })]);

    const [row] = await readRowList();

    expect(Number(row?.time)).toBe(1_795_850_100_000 + MINUTE_MS);
  });

  it("gives the one minute partition spare room for updates", async () => {
    const rowList = await reader<ReloptionsRow[]>`
      SELECT reloptions FROM pg_class WHERE relname = 'open_interest_history_1m'
    `;

    expect(rowList[0]?.reloptions).toContain("fillfactor=70");
  });

  it("rejects a batch that repeats a symbol and time, and changes nothing", async () => {
    await writer.writeChangeList([createChange("AAAUSDT", {})]);
    const contentBefore = await readRowList();

    await expect(
      writer.writeChangeList([createChange("BBBUSDT", {}), createChange("BBBUSDT", { high: 120 })]),
    ).rejects.toThrow(`Duplicate kline change key in batch: BBBUSDT ${String(KLINE_TIME)}`);
    await expect(
      writer.writeChangeList([
        createChange("AAAUSDT", { isCreationAllowed: false }),
        createChange("AAAUSDT", { high: 150 }),
      ]),
    ).rejects.toThrow(`Duplicate kline change key in batch: AAAUSDT ${String(KLINE_TIME)}`);

    expect(await readRowList()).toEqual(contentBefore);
  });

  it("cancels a query that waits longer than the statement timeout, and writes the same batch after the lock is gone", async () => {
    const lockConnection = postgres(postgresInstance.databaseUrl, { max: 1, onnotice: false });
    const shortTimeoutWriter = createKlineWriter({
      databaseUrl: postgresInstance.databaseUrl,
      statementTimeoutMs: 300,
    });
    const batchList = [createChange("AAAUSDT", {})];
    let elapsedMs = 0;
    let rejection: unknown = null;

    try {
      await lockConnection.begin(async (transaction) => {
        await transaction`LOCK TABLE open_interest_history_1m IN ACCESS EXCLUSIVE MODE`;
        const startedAt = performance.now();
        rejection = await Promise.race([
          shortTimeoutWriter.writeChangeList(batchList).catch((error: unknown) => error),
          new Promise((resolve) => setTimeout(resolve, 5000, "no timeout within 5 s")),
        ]);
        elapsedMs = performance.now() - startedAt;
      });

      expect(rejection).toMatchObject({ code: QUERY_CANCELED_CODE });
      expect(elapsedMs).toBeLessThan(3000);
      expect(await readRowList()).toEqual([]);

      await shortTimeoutWriter.writeChangeList(batchList);

      expect(await readRowList()).toHaveLength(1);
    } finally {
      await shortTimeoutWriter.close();
      await lockConnection.end({ timeout: 5 });
    }
  });

  it("opens at most two connections named after the application for five simultaneous writes", async () => {
    const poolDatabaseUrl = await createDatabase("pool_database");
    await runDbmate(poolDatabaseUrl, [...MIGRATION_ARGUMENT_LIST, "up"]);
    const lockConnection = postgres(poolDatabaseUrl, { max: 1, onnotice: false });
    const poolWriter = createKlineWriter({ databaseUrl: poolDatabaseUrl });
    const countConnections = async (): Promise<number> => {
      const [row] = await reader<ConnectionCountRow[]>`
        SELECT count(*)::int AS "connectionCount" FROM pg_stat_activity
        WHERE datname = 'pool_database' AND application_name = ${APPLICATION_NAME}
      `;

      return row?.connectionCount ?? 0;
    };
    const poolReader = postgres(poolDatabaseUrl, { max: 1, onnotice: false });
    let writePromiseList: Promise<unknown>[] = [];
    let settledConnectionCount = 0;

    try {
      await lockConnection.begin(async (transaction) => {
        await transaction`LOCK TABLE open_interest_history_1m IN ACCESS EXCLUSIVE MODE`;
        writePromiseList = ["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT", "EEEUSDT"].map((symbol) =>
          poolWriter.writeChangeList([createChange(symbol, {})]),
        );
        await vi.waitFor(async () => {
          expect(await countConnections()).toBe(2);
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
        settledConnectionCount = await countConnections();
      });
      await Promise.all(writePromiseList);

      const [countRow] = await poolReader<RowCountRow[]>`SELECT count(*)::int AS "rowCount" FROM open_interest_history`;

      expect(settledConnectionCount).toBe(2);
      expect(countRow?.rowCount).toBe(5);
    } finally {
      await Promise.allSettled(writePromiseList);
      await poolReader.end({ timeout: 5 });
      await poolWriter.close();
      await lockConnection.end({ timeout: 5 });
    }
  });

  it("rolls the migration back with dbmate", async () => {
    const rollbackDatabaseUrl = await createDatabase("rollback_database");
    const rollbackReader = postgres(rollbackDatabaseUrl, { max: 1, onnotice: false });

    await runDbmate(rollbackDatabaseUrl, [...MIGRATION_ARGUMENT_LIST, "up"]);
    const [beforeRollback] = await rollbackReader<TableNameRow[]>`
      SELECT to_regclass('open_interest_history')::text AS "tableName"
    `;

    const migrationCount = readdirSync(MIGRATIONS_DIR).filter((fileName) => fileName.endsWith(".sql")).length;

    for (let rollbackIndex = 0; rollbackIndex < migrationCount; rollbackIndex += 1) {
      await runDbmate(rollbackDatabaseUrl, [...MIGRATION_ARGUMENT_LIST, "down"]);
    }

    const [afterRollback] = await rollbackReader<TableNameRow[]>`
      SELECT to_regclass('open_interest_history')::text AS "tableName"
    `;
    const [afterRollbackPauseTable] = await rollbackReader<TableNameRow[]>`
      SELECT to_regclass('address_pause')::text AS "tableName"
    `;
    await rollbackReader.end({ timeout: 5 });

    expect(migrationCount).toBeGreaterThan(1);
    expect(beforeRollback?.tableName).toBe("open_interest_history");
    expect(afterRollback?.tableName).toBeNull();
    expect(afterRollbackPauseTable?.tableName).toBeNull();
  });
});
