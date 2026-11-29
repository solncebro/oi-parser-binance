import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startPostgresContainer } from "./database/postgresContainer.testHelper.js";
import type { StartedPostgres } from "./database/postgresContainer.types.js";
import { runMainUntilSignal } from "./mainProcess.testHelper.js";

const ADDRESS_NOT_ON_THIS_MACHINE = "203.0.113.77";
const PROCESS_TEST_TIMEOUT_MS = 60_000;

function countOccurrences(text: string, part: string): number {
  return text.split(part).length - 1;
}

describe("main process without any source address on the machine", () => {
  let postgresInstance: StartedPostgres;

  beforeAll(async () => {
    postgresInstance = await startPostgresContainer();
  });

  afterAll(async () => {
    await postgresInstance.stop();
  });

  it(
    "raises one alert about the missing addresses, no second fatal alert, and exits with code 1",
    async () => {
      const result = await runMainUntilSignal({
        preloadCodeList: [],
        databaseUrl: postgresInstance.databaseUrl,
        sourceAddressList: ADDRESS_NOT_ON_THIS_MACHINE,
        isSignalWanted: false,
      });

      expect(countOccurrences(result.stdout, '"alertKey":"fatal-no-address"')).toBe(1);
      expect(result.stdout).not.toContain('"alertKey":"fatal-error"');
      expect(result.stdout).toContain('"msg":"Application start failed"');
      expect(result.exitCode).toBe(1);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});
