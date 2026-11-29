import postgres from "postgres";

import { AddressPauseReasonEnum } from "../shared/oiParser.types.js";
import type {
  AddressPauseRow,
  AddressPauseStore,
  CreateAddressPauseStoreArgs,
  StoredAddressPause,
} from "./addressPauseStore.types.js";
import type { TableNameRow } from "./klineWriter.types.js";

const MAX_CONNECTION_COUNT = 1;
const CONNECT_TIMEOUT_SECONDS = 10;
const STATEMENT_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_SECONDS = 5;
const APPLICATION_NAME = "oi-parser-binance";
const FALLBACK_REASON = AddressPauseReasonEnum.Banned;
const REASON_BY_TEXT = new Map<string, AddressPauseReasonEnum>(
  Object.values(AddressPauseReasonEnum).map((reason) => [reason, reason]),
);

function parseReason(reasonText: string): AddressPauseReasonEnum {
  return REASON_BY_TEXT.get(reasonText) ?? FALLBACK_REASON;
}

function createAddressPauseStore(args: CreateAddressPauseStoreArgs): AddressPauseStore {
  const sql = postgres(args.databaseUrl, {
    max: MAX_CONNECTION_COUNT,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    connection: {
      application_name: APPLICATION_NAME,
      statement_timeout: STATEMENT_TIMEOUT_MS,
    },
    onnotice: false,
  });

  async function verifySchema(): Promise<void> {
    const rowList = await sql<TableNameRow[]>`SELECT to_regclass('address_pause')::text AS "tableName"`;

    const tableName = rowList[0]?.tableName ?? null;

    if (tableName === null) {
      throw new Error("Table address_pause is missing: run migrations");
    }
  }

  async function loadActivePauseList(now: number): Promise<StoredAddressPause[]> {
    const rowList = await sql<AddressPauseRow[]>`
      SELECT source_address AS "sourceAddress", reason, paused_until::text AS "pausedUntil"
      FROM address_pause
      WHERE paused_until > ${now}::bigint
      ORDER BY source_address
    `;

    return rowList.map((row) => ({
      sourceAddress: row.sourceAddress,
      reason: parseReason(row.reason),
      pausedUntil: Number(row.pausedUntil),
    }));
  }

  async function savePause(pause: StoredAddressPause): Promise<void> {
    await sql`
      INSERT INTO address_pause AS target (source_address, reason, paused_until, updated_at)
      VALUES (${pause.sourceAddress}, ${pause.reason}, ${pause.pausedUntil}::bigint, ${Date.now()}::bigint)
      ON CONFLICT (source_address) DO UPDATE SET
        reason = CASE WHEN excluded.paused_until >= target.paused_until THEN excluded.reason ELSE target.reason END,
        paused_until = GREATEST(target.paused_until, excluded.paused_until),
        updated_at = excluded.updated_at
    `;
  }

  async function close(): Promise<void> {
    await sql.end({ timeout: CLOSE_TIMEOUT_SECONDS });
  }

  return { verifySchema, loadActivePauseList, savePause, close };
}

export { createAddressPauseStore };
