import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runFlicker } from "./healthMonitor.flicker.testHelper.js";
import type { TimedMessage } from "./healthMonitor.flicker.testHelper.types.js";

const START_TIME = 1_795_850_000_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const SIX_HOURS_MS = 6 * HOUR_MS;

function countInHour(messageList: TimedMessage[], hourIndex: number): number {
  return messageList.filter(
    (message) => message.atMs >= hourIndex * HOUR_MS && message.atMs < (hourIndex + 1) * HOUR_MS,
  ).length;
}

function countStartingWith(messageList: TimedMessage[], prefix: string): number {
  return messageList.filter((message) => message.text.startsWith(prefix)).length;
}

describe("health monitor: flickering conditions", () => {
  let directoryPath = "";

  beforeEach(async () => {
    directoryPath = await mkdtemp(path.join(tmpdir(), "oi-flicker-"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(START_TIME);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    await rm(directoryPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it("sends at most one message per hour for a disk that crosses the limit every 5 minutes, and no recovery", async () => {
    const result = await runFlicker({
      kind: "disk",
      periodMs: 10 * MINUTE_MS,
      badMs: 5 * MINUTE_MS,
      durationMs: SIX_HOURS_MS,
      heartbeatFilePath: path.join(directoryPath, "heartbeat"),
    });

    for (let hourIndex = 0; hourIndex < 6; hourIndex += 1) {
      expect(countInHour(result.messageList, hourIndex)).toBeLessThanOrEqual(1);
    }

    expect(countStartingWith(result.messageList, "Disk free space")).toBeGreaterThanOrEqual(5);
    expect(countStartingWith(result.messageList, "Resolved")).toBe(0);
  });

  it("sends no recovery for an episode whose problem message was suppressed", async () => {
    const result = await runFlicker({
      kind: "disk",
      periodMs: 20 * MINUTE_MS,
      badMs: 5 * MINUTE_MS,
      durationMs: SIX_HOURS_MS,
      heartbeatFilePath: path.join(directoryPath, "heartbeat"),
    });
    const problemCount = countStartingWith(result.messageList, "Disk free space");
    const recoveryCount = countStartingWith(result.messageList, "Resolved");

    expect(result.episodeCount).toBeGreaterThanOrEqual(17);
    expect(problemCount).toBeGreaterThanOrEqual(5);
    expect(problemCount).toBeLessThanOrEqual(7);
    expect(recoveryCount).toBeLessThanOrEqual(problemCount);

    for (let hourIndex = 0; hourIndex < 6; hourIndex += 1) {
      expect(countInHour(result.messageList, hourIndex)).toBeLessThanOrEqual(2);
    }
  });

  it("sends at most two messages per episode of exchange silence that returns every 10 minutes", async () => {
    const result = await runFlicker({
      kind: "silence",
      periodMs: 10 * MINUTE_MS,
      badMs: MINUTE_MS,
      durationMs: SIX_HOURS_MS,
      heartbeatFilePath: path.join(directoryPath, "heartbeat"),
    });

    expect(result.episodeCount).toBeGreaterThanOrEqual(34);
    expect(countStartingWith(result.messageList, "No successful exchange responses")).toBeGreaterThanOrEqual(
      result.episodeCount - 1,
    );
    expect(result.messageList.length).toBeLessThanOrEqual(2 * result.episodeCount);
  });
});
