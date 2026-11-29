import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AddressPauseReasonEnum } from "../shared/oiParser.types.js";
import { createAddressPauseStore } from "./addressPauseStore.js";
import type { AddressPauseStore } from "./addressPauseStore.types.js";
import type { TableNameRow } from "./klineWriter.types.js";
import { MIGRATIONS_DIR, runDbmate, startPostgresContainer } from "./postgresContainer.testHelper.js";
import type { StartedPostgres } from "./postgresContainer.types.js";
import type { PauseRowRaw } from "./addressPauseStore.testHelper.types.js";

const NOW = 1_795_850_100_000;
const ADDRESS_A = "10.3.0.1";
const ADDRESS_B = "10.3.0.2";
const MIGRATION_ARGUMENT_LIST = ["--migrations-dir", MIGRATIONS_DIR, "--no-dump-schema"];

function buildDatabaseUrl(databaseUrl: string, databaseName: string): string {
  const url = new URL(databaseUrl);
  url.pathname = `/${databaseName}`;

  return url.toString();
}

describe("address pause store on a real PostgreSQL", () => {
  let postgresInstance: StartedPostgres;
  let reader: postgres.Sql;
  let store: AddressPauseStore;

  async function createDatabase(databaseName: string): Promise<string> {
    await reader.unsafe(`CREATE DATABASE ${databaseName}`);

    return buildDatabaseUrl(postgresInstance.databaseUrl, databaseName);
  }

  async function readPauseRow(sourceAddress: string): Promise<PauseRowRaw | undefined> {
    const rowList = await reader<PauseRowRaw[]>`
      SELECT reason, paused_until::text AS "pausedUntil", updated_at::text AS "updatedAt"
      FROM address_pause WHERE source_address = ${sourceAddress}
    `;

    return rowList[0];
  }

  beforeAll(async () => {
    postgresInstance = await startPostgresContainer();
    reader = postgres(postgresInstance.databaseUrl, { max: 1, onnotice: false });
    store = createAddressPauseStore({ databaseUrl: postgresInstance.databaseUrl });
  });

  afterAll(async () => {
    await store.close();
    await reader.end({ timeout: 5 });
    await postgresInstance.stop();
  });

  beforeEach(async () => {
    await reader`TRUNCATE address_pause`;
  });

  it("passes the schema check after migrations and rejects an empty database", async () => {
    await store.verifySchema();

    const emptyStore = createAddressPauseStore({ databaseUrl: await createDatabase("empty_pause_database") });

    await expect(emptyStore.verifySchema()).rejects.toThrow("Table address_pause is missing: run migrations");
    await emptyStore.close();
  });

  it("saves a pause and reads it back, stamping the update time", async () => {
    const before = Date.now();

    await store.savePause({
      sourceAddress: ADDRESS_A,
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: NOW + 60_000,
    });

    expect(await store.loadActivePauseList(NOW)).toEqual([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.RateLimited, pausedUntil: NOW + 60_000 },
    ]);

    const row = await readPauseRow(ADDRESS_A);

    expect(Number(row?.updatedAt)).toBeGreaterThanOrEqual(before);
    expect(Number(row?.updatedAt)).toBeLessThanOrEqual(Date.now());
  });

  it("keeps two addresses apart", async () => {
    await store.savePause({ sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 1000 });
    await store.savePause({
      sourceAddress: ADDRESS_B,
      reason: AddressPauseReasonEnum.Forbidden,
      pausedUntil: NOW + 2000,
    });

    expect(await store.loadActivePauseList(NOW)).toEqual([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 1000 },
      { sourceAddress: ADDRESS_B, reason: AddressPauseReasonEnum.Forbidden, pausedUntil: NOW + 2000 },
    ]);
  });

  it("never shortens a pause: a shorter later pause changes nothing", async () => {
    await store.savePause({
      sourceAddress: ADDRESS_A,
      reason: AddressPauseReasonEnum.Banned,
      pausedUntil: NOW + 10_000,
    });
    await store.savePause({
      sourceAddress: ADDRESS_A,
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: NOW + 5000,
    });

    expect(await store.loadActivePauseList(NOW)).toEqual([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 10_000 },
    ]);
  });

  it("extends a pause and takes the reason of the longer one", async () => {
    await store.savePause({
      sourceAddress: ADDRESS_A,
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: NOW + 5000,
    });
    await store.savePause({
      sourceAddress: ADDRESS_A,
      reason: AddressPauseReasonEnum.Banned,
      pausedUntil: NOW + 10_000,
    });

    expect(await store.loadActivePauseList(NOW)).toEqual([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 10_000 },
    ]);
  });

  it("takes the reason of the newer record when the borders are equal", async () => {
    await store.savePause({ sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 5000 });
    await store.savePause({
      sourceAddress: ADDRESS_A,
      reason: AddressPauseReasonEnum.Forbidden,
      pausedUntil: NOW + 5000,
    });

    expect(await store.loadActivePauseList(NOW)).toEqual([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Forbidden, pausedUntil: NOW + 5000 },
    ]);
  });

  it("does not read an expired pause, and treats the border itself as expired", async () => {
    await store.savePause({ sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW - 1 });
    await store.savePause({ sourceAddress: ADDRESS_B, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW });

    expect(await store.loadActivePauseList(NOW)).toEqual([]);
  });

  it("reads an unknown reason as banned", async () => {
    await reader`
      INSERT INTO address_pause (source_address, reason, paused_until, updated_at)
      VALUES (${ADDRESS_A}, 'somethingNew', ${NOW + 1000}, ${NOW})
    `;

    expect(await store.loadActivePauseList(NOW)).toEqual([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 1000 },
    ]);
  });

  it("passes address text as a parameter, not as SQL", async () => {
    const trickyAddress = "10.3.0.9'; DROP TABLE address_pause; --";

    await store.savePause({
      sourceAddress: trickyAddress,
      reason: AddressPauseReasonEnum.Banned,
      pausedUntil: NOW + 1000,
    });

    expect(await store.loadActivePauseList(NOW)).toEqual([
      { sourceAddress: trickyAddress, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 1000 },
    ]);
  });

  it("removes the table when the migration is rolled back", async () => {
    const rollbackDatabaseUrl = await createDatabase("pause_rollback_database");
    const rollbackReader = postgres(rollbackDatabaseUrl, { max: 1, onnotice: false });

    await runDbmate(rollbackDatabaseUrl, [...MIGRATION_ARGUMENT_LIST, "up"]);

    const [beforeRollback] = await rollbackReader<
      TableNameRow[]
    >`SELECT to_regclass('address_pause')::text AS "tableName"`;

    await runDbmate(rollbackDatabaseUrl, [...MIGRATION_ARGUMENT_LIST, "down"]);

    const [afterRollback] = await rollbackReader<
      TableNameRow[]
    >`SELECT to_regclass('address_pause')::text AS "tableName"`;
    const [klineTable] = await rollbackReader<
      TableNameRow[]
    >`SELECT to_regclass('open_interest_history')::text AS "tableName"`;

    await rollbackReader.end({ timeout: 5 });

    expect(beforeRollback?.tableName).toBe("address_pause");
    expect(afterRollback?.tableName).toBeNull();
    expect(klineTable?.tableName).toBe("open_interest_history");
  });
});
