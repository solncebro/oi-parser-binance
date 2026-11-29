import postgres from "postgres";

import type { KlineWriteResult, KlineWriter, MinuteKlineChange } from "../shared/oiParser.types.js";
import type { CreateKlineWriterArgs, TableNameRow } from "./klineWriter.types.js";
import { splitIntoWriteChunkList } from "./writeChunk.js";

const MAX_CONNECTION_COUNT = 2;
const CONNECT_TIMEOUT_SECONDS = 10;
const DEFAULT_STATEMENT_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_SECONDS = 5;
const APPLICATION_NAME = "oi-parser-binance";

function findDuplicateChange(changeList: MinuteKlineChange[]): MinuteKlineChange | null {
  const changeByKey = new Map<string, MinuteKlineChange>();

  for (const change of changeList) {
    const key = `${String(change.time)}|${change.symbol}`;

    if (changeByKey.has(key)) {
      return change;
    }

    changeByKey.set(key, change);
  }

  return null;
}

function createKlineWriter(args: CreateKlineWriterArgs): KlineWriter {
  const sql = postgres(args.databaseUrl, {
    max: MAX_CONNECTION_COUNT,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    connection: {
      application_name: APPLICATION_NAME,
      statement_timeout: args.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS,
    },
    onnotice: false,
  });

  async function upsertChunk(chunkList: MinuteKlineChange[]): Promise<number> {
    const symbolList = chunkList.map((change) => change.symbol);
    const timeList = chunkList.map((change) => change.time);
    const openList = chunkList.map((change) => change.open);
    const highList = chunkList.map((change) => change.high);
    const lowList = chunkList.map((change) => change.low);
    const closeList = chunkList.map((change) => change.close);

    const result = await sql`
      INSERT INTO open_interest_history AS target (exchange, symbol, "interval", "time", "open", high, low, "close")
      SELECT 'Binance', batch.symbol, '1m', batch."time", batch."open", batch.high, batch.low, batch."close"
      FROM unnest(
        ${symbolList}::text[], ${timeList}::bigint[], ${openList}::float8[],
        ${highList}::float8[], ${lowList}::float8[], ${closeList}::float8[]
      ) AS batch(symbol, "time", "open", high, low, "close")
      ON CONFLICT (exchange, symbol, "interval", "time") DO UPDATE SET
        high = GREATEST(target.high, excluded.high),
        low = LEAST(target.low, excluded.low),
        "close" = excluded."close"
      WHERE (target.high, target.low, target."close") IS DISTINCT FROM
            (GREATEST(target.high, excluded.high), LEAST(target.low, excluded.low), excluded."close")
    `;

    return result.count;
  }

  async function updateChunk(chunkList: MinuteKlineChange[]): Promise<number> {
    const symbolList = chunkList.map((change) => change.symbol);
    const timeList = chunkList.map((change) => change.time);
    const highList = chunkList.map((change) => change.high);
    const lowList = chunkList.map((change) => change.low);
    const closeList = chunkList.map((change) => change.close);

    const result = await sql`
      UPDATE open_interest_history AS target SET
        high = GREATEST(target.high, batch.high),
        low = LEAST(target.low, batch.low),
        "close" = batch."close"
      FROM unnest(
        ${symbolList}::text[], ${timeList}::bigint[], ${highList}::float8[],
        ${lowList}::float8[], ${closeList}::float8[]
      ) AS batch(symbol, "time", high, low, "close")
      WHERE target.exchange = 'Binance' AND target."interval" = '1m'
        AND target.symbol = batch.symbol AND target."time" = batch."time"
        AND (target.high, target.low, target."close") IS DISTINCT FROM
            (GREATEST(target.high, batch.high), LEAST(target.low, batch.low), batch."close")
    `;

    return result.count;
  }

  async function verifySchema(): Promise<void> {
    const rowList = await sql<TableNameRow[]>`SELECT to_regclass('open_interest_history_1m')::text AS "tableName"`;

    const tableName = rowList[0]?.tableName ?? null;

    if (tableName === null) {
      throw new Error("Table open_interest_history_1m is missing: run migrations");
    }
  }

  async function writeChangeList(changeList: MinuteKlineChange[]): Promise<KlineWriteResult> {
    const duplicateChange = findDuplicateChange(changeList);

    if (duplicateChange !== null) {
      throw new Error(`Duplicate kline change key in batch: ${duplicateChange.symbol} ${String(duplicateChange.time)}`);
    }

    const startedAt = performance.now();
    let upsertRowCount = 0;
    let updateOnlyRowCount = 0;

    for (const chunkList of splitIntoWriteChunkList(changeList.filter((change) => change.isCreationAllowed))) {
      upsertRowCount += await upsertChunk(chunkList);
    }

    for (const chunkList of splitIntoWriteChunkList(changeList.filter((change) => !change.isCreationAllowed))) {
      updateOnlyRowCount += await updateChunk(chunkList);
    }

    return { upsertRowCount, updateOnlyRowCount, durationMs: performance.now() - startedAt };
  }

  async function close(): Promise<void> {
    await sql.end({ timeout: CLOSE_TIMEOUT_SECONDS });
  }

  return { verifySchema, writeChangeList, close };
}

export { createKlineWriter };
