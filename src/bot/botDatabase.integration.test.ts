import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startPostgresContainer } from "../database/postgresContainer.testHelper.js";
import type { ConnectionCountRow, StartedPostgres } from "../database/postgresContainer.types.js";
import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { getMinuteStart, MINUTE_MS } from "../shared/time.js";
import { BotReportEnum } from "./bot.types.js";
import { createBotDatabase, createReadOnlySql } from "./botDatabase.js";
import type { BotDatabase, ServerTimeRowRaw } from "./botDatabase.types.js";
import { expectValidLayout, readPlainText } from "./botMarkup.testHelper.js";
import { createBotReports } from "./botReports.js";
import type { SettingRow } from "./botDatabase.integration.testHelper.types.js";
import { createSnapshotRing } from "./snapshotRing.js";

const HOUR_MS = 3_600_000;
const APPLICATION_NAME = "oi-parser-binance-bot";
const SAFE_SECOND_LIMIT = 50;

function readLineList(text: string): string[] {
  expectValidLayout(text);

  return readPlainText(text)
    .split("\n")
    .filter((line) => line.length > 0);
}

describe("bot database on a real PostgreSQL", () => {
  let postgresInstance: StartedPostgres;
  let writer: postgres.Sql;
  let database: BotDatabase | null = null;

  function getDatabase(): BotDatabase {
    if (database === null) {
      throw new Error("The bot database is not created");
    }

    return database;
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

  async function waitForSafeSecond(): Promise<void> {
    const serverTimeMs = await readServerTimeMs();
    const secondInMinute = (serverTimeMs % MINUTE_MS) / 1000;

    if (secondInMinute >= SAFE_SECOND_LIMIT) {
      await new Promise<void>((resolve) => setTimeout(resolve, MINUTE_MS - (serverTimeMs % MINUTE_MS) + 1000));
    }
  }

  async function countBotConnections(): Promise<number> {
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
    database = createBotDatabase({ databaseUrl: postgresInstance.databaseUrl });
  });

  afterEach(async () => {
    await database?.close();
    database = null;
  });

  it("counts the minutes of each coin inside the window: the start is included, the end is not", async () => {
    const endMs = Date.UTC(2026, 0, 1, 12, 0);

    await insertRowList("AAAUSDT", endMs - 2 * HOUR_MS - MINUTE_MS, endMs);
    await insertRowList("BBBUSDT", endMs - HOUR_MS, endMs - HOUR_MS + 2 * MINUTE_MS);
    await insertRowList("CCCUSDT", endMs, endMs + MINUTE_MS);

    const rows = await getDatabase().readCoverage({
      windowStartMs: endMs - 2 * HOUR_MS,
      windowEndMs: endMs,
      lastMinuteStartMs: endMs - MINUTE_MS,
    });

    expect(rows.minuteCountBySymbol).toEqual({ AAAUSDT: 120, BBBUSDT: 3 });
  });

  it("counts the coins that have a row exactly in the last full minute", async () => {
    const endMs = Date.UTC(2026, 0, 1, 12, 0);

    await insertRowList("AAAUSDT", endMs - 10 * MINUTE_MS, endMs - MINUTE_MS);
    await insertRowList("BBBUSDT", endMs - 10 * MINUTE_MS, endMs - 2 * MINUTE_MS);
    await insertRowList("CCCUSDT", endMs - MINUTE_MS, endMs - MINUTE_MS);
    await insertRowList("DDDUSDT", endMs - 10 * MINUTE_MS, endMs - 3 * MINUTE_MS);
    await insertRowList("DDDUSDT", endMs - MINUTE_MS, endMs - MINUTE_MS);

    const rows = await getDatabase().readCoverage({
      windowStartMs: endMs - HOUR_MS,
      windowEndMs: endMs,
      lastMinuteStartMs: endMs - MINUTE_MS,
    });

    expect(rows.lastMinuteSymbolCount).toBe(3);
  });

  it("returns the last row time of the coins that have rows after the given time", async () => {
    const serverNowMs = await readServerTimeMs();
    const recentTimeMs = serverNowMs - 2 * MINUTE_MS;
    const oldTimeMs = serverNowMs - 30 * MINUTE_MS;

    await insertRowList("RECENTUSDT", recentTimeMs - 3 * MINUTE_MS, recentTimeMs);
    await insertRowList("OLDUSDT", oldTimeMs - 3 * MINUTE_MS, oldTimeMs);

    expect(await getDatabase().readLastTimeBySymbol(serverNowMs - 10 * MINUTE_MS)).toEqual({
      RECENTUSDT: recentTimeMs,
    });
    expect(await getDatabase().readLastTimeBySymbol(serverNowMs - HOUR_MS)).toEqual({
      RECENTUSDT: recentTimeMs,
      OLDUSDT: oldTimeMs,
    });
  });

  it("reads the time of the database server", async () => {
    const beforeMs = await readServerTimeMs();
    const serverTimeMs = await getDatabase().readServerTimeMs();
    const afterMs = await readServerTimeMs();

    expect(serverTimeMs).toBeGreaterThanOrEqual(beforeMs);
    expect(serverTimeMs).toBeLessThanOrEqual(afterMs);
  });

  it("returns empty results for an empty table", async () => {
    const rows = await getDatabase().readCoverage({ windowStartMs: 0, windowEndMs: Date.now(), lastMinuteStartMs: 0 });

    expect(rows).toEqual({ minuteCountBySymbol: {}, lastMinuteSymbolCount: 0 });
    expect(await getDatabase().readLastTimeBySymbol(0)).toEqual({});
  });

  it("keeps symbol names with quotes and non-Latin letters as they are", async () => {
    const endMs = Date.UTC(2026, 0, 1, 12, 0);

    await insertRowList("O'NEILUSDT", endMs - 2 * MINUTE_MS, endMs - MINUTE_MS);
    await insertRowList("币安人生USDT", endMs - 2 * MINUTE_MS, endMs - MINUTE_MS);

    const rows = await getDatabase().readCoverage({
      windowStartMs: endMs - HOUR_MS,
      windowEndMs: endMs,
      lastMinuteStartMs: endMs - MINUTE_MS,
    });

    expect(rows.minuteCountBySymbol).toEqual({ "O'NEILUSDT": 2, 币安人生USDT: 2 });
    expect(rows.lastMinuteSymbolCount).toBe(2);
  });

  it("uses one connection named after the bot for simultaneous reads and none after close", async () => {
    const readList = Array.from({ length: 5 }, () => getDatabase().readServerTimeMs());

    await Promise.all(readList);

    expect(await countBotConnections()).toBe(1);

    await getDatabase().close();
    database = null;

    expect(await countBotConnections()).toBe(0);
  });

  it("rejects when the table is missing", async () => {
    await writer.unsafe("CREATE DATABASE empty_bot_database");

    const emptyUrl = new URL(postgresInstance.databaseUrl);

    emptyUrl.pathname = "/empty_bot_database";

    const emptyDatabase = createBotDatabase({ databaseUrl: emptyUrl.toString() });

    await expect(emptyDatabase.readLastTimeBySymbol(0)).rejects.toThrow("open_interest_history_1m");
    await emptyDatabase.close();
  });

  describe("read-only access", () => {
    let readOnlySql: postgres.Sql;

    beforeEach(() => {
      readOnlySql = createReadOnlySql(postgresInstance.databaseUrl);
    });

    afterEach(async () => {
      await readOnlySql.end({ timeout: 5 });
    });

    it("opens the session in read-only mode", async () => {
      const [row] = await readOnlySql<SettingRow[]>`SELECT current_setting('default_transaction_read_only') AS setting`;

      expect(row?.setting).toBe("on");
    });

    it("limits one query to 15 seconds", async () => {
      const [row] = await readOnlySql<SettingRow[]>`SELECT current_setting('statement_timeout') AS setting`;

      expect(row?.setting).toBe("15s");
    });

    it("refuses to insert, update, delete or create", async () => {
      await insertRowList("AAAUSDT", 0, 0);

      await expect(
        readOnlySql`INSERT INTO open_interest_history (exchange, symbol, "interval", "time") VALUES ('Binance', 'X', '1m', 1)`,
      ).rejects.toThrow("read-only transaction");
      await expect(readOnlySql`UPDATE open_interest_history SET "open" = 5`).rejects.toThrow("read-only transaction");
      await expect(readOnlySql`DELETE FROM open_interest_history`).rejects.toThrow("read-only transaction");
      await expect(readOnlySql`CREATE TABLE bot_must_not_create (id int)`).rejects.toThrow("read-only transaction");
    });
  });

  describe("answers built from real rows", () => {
    beforeEach(async () => {
      await waitForSafeSecond();
    });

    it("builds the gaps, the lag and the status from the rows of the database", async () => {
      const serverNowMs = await readServerTimeMs();
      const currentMinuteMs = getMinuteStart(serverNowMs);
      const hourStartMs = currentMinuteMs - HOUR_MS;

      await insertRowList("AAAUSDT", hourStartMs, currentMinuteMs - MINUTE_MS);
      await insertRowList("币安人生USDT", hourStartMs, currentMinuteMs - 6 * MINUTE_MS);
      await insertRowList("BBBUSDT", hourStartMs + 4 * MINUTE_MS, currentMinuteMs - MINUTE_MS);

      const memoryLogger = createMemoryLogger();
      const reports = createBotReports({
        appStartedAtMs: serverNowMs - 5 * HOUR_MS,
        pollingStartedAtMs: serverNowMs - 5 * HOUR_MS,
        appVersion: "0123456789abcdef",
        sourceAddressList: ["203.0.113.10"],
        database: getDatabase(),
        snapshotRing: createSnapshotRing(),
        problemSource: { getActiveProblemList: () => [], getRecentEventList: () => [] },
        readSymbolList: () => ["AAAUSDT", "币安人生USDT", "BBBUSDT", "CCCUSDT"],
        logger: memoryLogger.logger,
      });

      const gapsText = await reports.build(BotReportEnum.Gaps);
      const gapsLineList = readLineList(gapsText);

      expect(gapsLineList[0]).toBe("🟡 GAPS — last 60 min");
      expect(gapsLineList).toContain("Coins with gaps   3 of 4");
      expect(gapsLineList).toContain("Minutes missing   69");
      expect(gapsLineList).toContain("No rows at all    1 coin");

      const gapRowList = gapsLineList.filter((line) => /\d+\/60 +\d+$/.test(line));

      expect(gapRowList).toHaveLength(2);
      expect(gapRowList[0]).toMatch(/^币安人生USDT +55\/60 +5$/);
      expect(gapRowList[1]).toMatch(/^BBBUSDT +56\/60 +4$/);

      const lagText = await reports.build(BotReportEnum.Lag);
      const lagLineList = readLineList(lagText);
      const lagRowList = lagLineList.filter((line) => / \d+ min( \d+ s)?$/.test(line) && line.includes("USDT"));

      expect(lagRowList).toHaveLength(3);
      expect(lagRowList[0]).toMatch(/^币安人生USDT +6 min( \d+ s)?$/);
      expect(lagLineList.some((line) => /^Median +\d min( \d+ s)?$/.test(line))).toBe(true);
      expect(lagLineList).toContain("Behind > 5 min    1 of 3");

      const statusText = await reports.build(BotReportEnum.Status);
      const statusLineList = readLineList(statusText);

      expect(statusLineList).toContain("In list           4");
      expect(statusLineList).toContain("Full last minute  2");
      expect(statusLineList).toContain("With gaps, 1 h    3 ⚠️");
      expect(statusLineList.some((line) => /^Median +1 min( \d+ s)?$/.test(line))).toBe(true);
      expect(statusLineList.some((line) => /^Worst +6 min( \d+ s)?$/.test(line))).toBe(true);
      expect(memoryLogger.recordList.filter((record) => record.level >= 50)).toEqual([]);
    });
  });
});
