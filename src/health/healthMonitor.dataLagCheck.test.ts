import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatUtcTimestamp } from "../shared/time.js";
import { createRecoveryHarness } from "./healthMonitor.recovery.testHelper.js";
import type { RecoveryHarness } from "./healthMonitor.recovery.testHelper.types.js";

const START_TIME = 1_795_850_000_000;
const CHECK_PROBLEM_KEY = "data-lag-check-failed";

describe("health monitor: data lag check problem", () => {
  let directoryPath = "";
  let harness: RecoveryHarness;

  beforeEach(async () => {
    directoryPath = await mkdtemp(path.join(tmpdir(), "oi-data-lag-check-"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(START_TIME);
    harness = createRecoveryHarness({ heartbeatFilePath: path.join(directoryPath, "heartbeat") });
  });

  afterEach(async () => {
    harness.monitor.stop();
    vi.useRealTimers();
    await rm(directoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it("raises Data lag check failing with the text without the connection string", () => {
    harness.monitor.handleDataLagCheckFailed(new Error("connection to postgres://user:pass@host/db lost"));

    expect(harness.alertList).toEqual([
      {
        key: CHECK_PROBLEM_KEY,
        text: "Data lag check cannot read the database: connection to postgres://*** lost",
        minRepeatIntervalMs: 3_600_000,
      },
    ]);
    expect(JSON.stringify(harness.alertList)).not.toContain("pass");
    expect(harness.monitor.getActiveProblemList()).toMatchObject([
      { key: CHECK_PROBLEM_KEY, title: "Data lag check failing" },
    ]);
  });

  it("clears the check problem on a good read", () => {
    harness.monitor.handleDataLagCheckFailed(new Error("connection lost"));
    harness.monitor.handleDataLagCheckSucceeded();

    expect(harness.monitor.getActiveProblemList()).toEqual([]);
    expect(harness.alertList.map((alert) => alert.text)).toEqual([
      "Data lag check cannot read the database: connection lost",
      `Resolved: Data lag check failing (since ${formatUtcTimestamp(START_TIME)}, lasted 0 s)`,
    ]);
  });
});
