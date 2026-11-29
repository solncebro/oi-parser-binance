import { describe, expect, it } from "vitest";

import { countAliveMainProcesses, runMainUntilSignal } from "./mainProcess.testHelper.js";

const LATE_FAILURE_PRELOAD_CODE =
  "process.on('SIGTERM', () => queueMicrotask(() => { throw new Error('late failure after the signal'); }));";
const PROCESS_TEST_TIMEOUT_MS = 30_000;
const SHORT_WAIT_TIMEOUT_MS = 200;
const REJECTED_BY_DRIVER_DATABASE_URL = "postgres://oi_test:oi_test@127.0.0.1:1/oi_test?target_session_attrs=bogus";

describe("main process", () => {
  it(
    "treats a stop signal during start as a normal stop: info record, no fatal record, exit code 0",
    async () => {
      const result = await runMainUntilSignal({ preloadCodeList: [] });

      expect(result.stdout).toContain("Shutdown signal received");
      expect(result.stdout).toContain('"msg":"Application start interrupted by stop request"');
      expect(result.stdout).not.toContain('"level":60');
      expect(result.stdout).not.toContain("Application start failed");
      expect(result.exitCode).toBe(0);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    "exits with code 1 when an uncaught exception comes after the stop signal, keeping the fatal record",
    async () => {
      const result = await runMainUntilSignal({ preloadCodeList: [LATE_FAILURE_PRELOAD_CODE] });

      expect(result.stdout).toContain("Shutdown signal received");
      expect(result.stdout).toContain('"level":60');
      expect(result.stdout).toContain('"msg":"Uncaught exception"');
      expect(result.exitCode).toBe(1);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    "reports the start failure as a fatal error and exits with code 1",
    async () => {
      const result = await runMainUntilSignal({ preloadCodeList: [], databaseUrl: REJECTED_BY_DRIVER_DATABASE_URL });

      expect(result.stdout).toContain('"msg":"Application start failed"');
      expect(result.stdout).toContain('"msg":"fatal error"');
      expect(result.stdout).toContain("target_session_attrs bogus is not supported");
      expect(result.stdout).not.toContain("Shutdown signal received");
      expect(result.exitCode).toBe(1);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    "leaves no live child process when the wait runs out",
    async () => {
      await expect(runMainUntilSignal({ preloadCodeList: [], waitTimeoutMs: SHORT_WAIT_TIMEOUT_MS })).rejects.toThrow(
        "did not exit within",
      );

      expect(countAliveMainProcesses()).toBe(0);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});
