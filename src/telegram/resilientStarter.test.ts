import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { createResilientStarter } from "./resilientStarter.js";

const ERROR_LEVEL = 50;

describe("resilient starter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the attempt once on start and never rejects when it fails", async () => {
    const { logger, recordList } = createMemoryLogger();
    const attempt = vi.fn(() => Promise.reject(new Error("down bot123456:ABC-def_1")));
    const starter = createResilientStarter({ attempt, retryDelayMs: 60_000, label: "test bot", logger });

    await expect(starter.start()).resolves.toBeUndefined();

    expect(attempt).toHaveBeenCalledTimes(1);

    const errorList = recordList.filter((record) => record.level === ERROR_LEVEL);

    expect(errorList).toHaveLength(1);
    expect(errorList[0]?.msg).toBe("test bot start attempt failed, retrying in 60 s");
    expect(JSON.stringify(errorList)).not.toContain("123456:");
    starter.stop();
  });

  it("repeats a failed attempt after the delay until it succeeds, then stops repeating", async () => {
    const { logger } = createMemoryLogger();
    const attempt = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("first"))
      .mockRejectedValueOnce(new Error("second"))
      .mockResolvedValue(undefined);
    const starter = createResilientStarter({ attempt, retryDelayMs: 1000, label: "test bot", logger });

    await starter.start();
    await vi.advanceTimersByTimeAsync(999);

    expect(attempt).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);

    expect(attempt).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1000);

    expect(attempt).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it("schedules one repeat on request, however many requests come", async () => {
    const { logger } = createMemoryLogger();
    const attempt = vi.fn(() => Promise.resolve());
    const starter = createResilientStarter({ attempt, retryDelayMs: 1000, label: "test bot", logger });

    starter.requestRetry();
    starter.requestRetry();
    starter.requestRetry();
    await vi.advanceTimersByTimeAsync(1000);

    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("does not repeat after the stop, and drops a repeat that was already scheduled", async () => {
    const { logger } = createMemoryLogger();
    const attempt = vi.fn(() => Promise.reject(new Error("down")));
    const starter = createResilientStarter({ attempt, retryDelayMs: 1000, label: "test bot", logger });

    await starter.start();
    starter.stop();
    await vi.advanceTimersByTimeAsync(5000);

    expect(attempt).toHaveBeenCalledTimes(1);

    starter.requestRetry();
    await vi.advanceTimersByTimeAsync(5000);

    expect(attempt).toHaveBeenCalledTimes(1);
  });
});
