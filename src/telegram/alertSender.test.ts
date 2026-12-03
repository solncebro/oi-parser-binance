import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { formatUtcTimestamp } from "../shared/time.js";
import { createAlertSender } from "./alertSender.js";
import type { CollectSendOffsetListArgs, TimerWithRef } from "./alertSender.testHelper.types.js";
import type { AlertTransport, DrainableAlertSender } from "./alertSender.types.js";

const WARN_LEVEL = 40;
const ERROR_LEVEL = 50;
const DEBUG_LEVEL = 20;
const INFO_LEVEL = 30;
const BASE_TIME = 1_795_850_000_000;

function buildHeader(timeMs: number): string {
  return `[oi-parser-binance] ${formatUtcTimestamp(timeMs)}\n`;
}

function createFakeTransport(implementation?: (text: string) => Promise<void>) {
  const sendText = vi.fn(implementation ?? (() => Promise.resolve()));
  const transport: AlertTransport = { sendText };

  return { transport, sendText };
}

describe("createAlertSender", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the text with the service prefix as plain text", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "Something happened", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledWith(`${buildHeader(BASE_TIME)}Something happened`);
  });

  it("returns immediately without waiting for the send", () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport(() => new Promise<void>(() => undefined));
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });

    expect(sendText).not.toHaveBeenCalled();
  });

  it("writes an alert that passed suppression to the log at warn level", async () => {
    const { logger, recordList } = createMemoryLogger();
    const { transport } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: 60_000 });
    sender.sendAlert({ key: "b", text: "second", minRepeatIntervalMs: 60_000 });
    await sender.drain();

    const warnList = recordList.filter((record) => record.level === WARN_LEVEL);

    expect(warnList).toHaveLength(2);
    expect(warnList[0]).toMatchObject({ alertKey: "a", alertText: "first" });
    expect(warnList[1]).toMatchObject({ alertKey: "b", alertText: "second" });
  });

  it("writes a routine alert to the log at info level instead of warn and still sends it", async () => {
    const { logger, recordList } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "report", text: "routine", minRepeatIntervalMs: 0, isRoutine: true });
    sender.sendAlert({ key: "b", text: "real", minRepeatIntervalMs: 0, isRoutine: false });
    await sender.drain();

    const alertRecordList = recordList.filter((record) => record.msg === "alert");

    expect(alertRecordList).toHaveLength(2);
    expect(alertRecordList[0]).toMatchObject({ level: INFO_LEVEL, alertKey: "report", alertText: "routine" });
    expect(alertRecordList[1]).toMatchObject({ level: WARN_LEVEL, alertKey: "b" });
    expect(sendText).toHaveBeenCalledTimes(2);
  });

  it("writes a routine alert to the log at info level when Telegram is not configured", () => {
    const { logger, recordList } = createMemoryLogger();
    const sender = createAlertSender({ transport: null, logger });

    sender.sendAlert({ key: "report", text: "routine", minRepeatIntervalMs: 0, isRoutine: true });

    expect(recordList.filter((record) => record.msg === "alert").map((record) => record.level)).toEqual([INFO_LEVEL]);
  });

  it("writes a suppressed alert to the log once, at debug level only", async () => {
    const { logger, recordList } = createMemoryLogger();
    const { transport } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: 60_000 });
    sender.sendAlert({ key: "a", text: "second", minRepeatIntervalMs: 60_000 });
    await sender.drain();

    expect(recordList.filter((record) => record.level === WARN_LEVEL)).toHaveLength(1);

    const debugList = recordList.filter((record) => record.level === DEBUG_LEVEL);

    expect(debugList).toHaveLength(1);
    expect(debugList[0]).toMatchObject({ alertKey: "a", alertText: "second", msg: "alert suppressed as a repeat" });
  });

  it("suppresses a repeat of the same key within the interval and logs it at debug level", async () => {
    const { logger, recordList } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: 60_000 });
    vi.setSystemTime(Date.now() + 59_999);
    sender.sendAlert({ key: "a", text: "second", minRepeatIntervalMs: 60_000 });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(recordList.some((record) => record.level === DEBUG_LEVEL)).toBe(true);
  });

  it("sends again once the interval has passed", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: 60_000 });
    await sender.drain();
    vi.setSystemTime(Date.now() + 60_000);
    sender.sendAlert({ key: "a", text: "second", minRepeatIntervalMs: 60_000 });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
  });

  it("counts the interval from the last sent alert, not from a suppressed one", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: 60_000 });
    await sender.drain();
    vi.setSystemTime(Date.now() + 40_000);
    sender.sendAlert({ key: "a", text: "suppressed", minRepeatIntervalMs: 60_000 });
    vi.setSystemTime(Date.now() + 20_000);
    sender.sendAlert({ key: "a", text: "third", minRepeatIntervalMs: 60_000 });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText).toHaveBeenLastCalledWith(`${buildHeader(BASE_TIME + 60_000)}third`);
  });

  it("still suppresses a repeat after a successful send", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "disk-space", text: "Disk is full", minRepeatIntervalMs: 3_600_000 });
    await sender.drain();
    vi.setSystemTime(Date.now() + 1000);
    sender.sendAlert({ key: "disk-space", text: "Disk is full", minRepeatIntervalMs: 3_600_000 });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("treats a send that does not finish in 15 seconds as a failure and moves on to the next alert", async () => {
    const { logger, recordList } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sendText.mockImplementationOnce(() => new Promise<void>(() => undefined));
    sender.sendAlert({ key: "a", text: "hangs", minRepeatIntervalMs: 0 });
    sender.sendAlert({ key: "b", text: "next", minRepeatIntervalMs: 0 });

    const drained = sender.drain();

    await vi.advanceTimersByTimeAsync(14_999);

    expect(sendText).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await drained;

    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText).toHaveBeenLastCalledWith(`${buildHeader(BASE_TIME)}next`);

    const errorList = recordList.filter((record) => record.level === ERROR_LEVEL);

    expect(errorList).toHaveLength(1);
    expect(errorList[0]).toMatchObject({ alertKey: "a", errorText: "Alert send timed out" });
  });

  it("does not send the same alert separately after a timed out send, it waits for the retry", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sendText.mockImplementationOnce(() => new Promise<void>(() => undefined));
    sender.sendAlert({ key: "a", text: "hangs", minRepeatIntervalMs: 3_600_000 });

    const firstDrain = sender.drain();

    await vi.advanceTimersByTimeAsync(15_000);
    await firstDrain;
    sender.sendAlert({ key: "a", text: "again", minRepeatIntervalMs: 3_600_000 });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText).toHaveBeenLastCalledWith(`${buildHeader(BASE_TIME + 15_000)}again`);
  });

  it("leaves no pending timer after a normal send", async () => {
    const { logger } = createMemoryLogger();
    const { transport } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves only the retry timer after a failed send", async () => {
    const { logger } = createMemoryLogger();
    const { transport } = createFakeTransport(() => Promise.reject(new Error("network down")));
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(vi.getTimerCount()).toBe(1);
  });

  it("keeps different keys independent", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "one", minRepeatIntervalMs: 60_000 });
    sender.sendAlert({ key: "b", text: "two", minRepeatIntervalMs: 60_000 });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
  });

  it("always sends when the interval is 0", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "one", minRepeatIntervalMs: 0 });
    sender.sendAlert({ key: "a", text: "two", minRepeatIntervalMs: 0 });
    sender.sendAlert({ key: "a", text: "three", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(3);
  });

  it("sends one at a time in the order of arrival", async () => {
    const { logger } = createMemoryLogger();
    const eventList: string[] = [];
    const { transport } = createFakeTransport(async (text) => {
      eventList.push(`start ${text}`);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 100);
      });
      eventList.push(`end ${text}`);
    });
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "one", minRepeatIntervalMs: 0 });
    sender.sendAlert({ key: "b", text: "two", minRepeatIntervalMs: 0 });

    const drained = sender.drain();

    await vi.advanceTimersByTimeAsync(300);
    await drained;

    expect(eventList).toEqual([
      `start ${buildHeader(BASE_TIME)}one`,
      `end ${buildHeader(BASE_TIME)}one`,
      `start ${buildHeader(BASE_TIME)}two`,
      `end ${buildHeader(BASE_TIME)}two`,
    ]);
  });

  it("does not throw on a failed send, logs it at error level and sends the next alert", async () => {
    const { logger, recordList } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport((text) =>
      text.includes("first") ? Promise.reject(new Error("network down")) : Promise.resolve(),
    );
    const sender = createAlertSender({ logger, transport });

    expect(() => {
      sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: 0 });
      sender.sendAlert({ key: "b", text: "second", minRepeatIntervalMs: 0 });
    }).not.toThrow();
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);

    const errorList = recordList.filter((record) => record.level === ERROR_LEVEL);

    expect(errorList).toHaveLength(1);
    expect(JSON.stringify(errorList[0])).toContain("network down");
  });

  it("masks the bot token in the logged error", async () => {
    const { logger, recordList } = createMemoryLogger();
    const { transport } = createFakeTransport(() =>
      Promise.reject(new Error("request to https://api.telegram.org/bot123456:ABC-def_1/sendMessage failed")),
    );
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });
    await sender.drain();

    const serialized = JSON.stringify(recordList.filter((record) => record.level === ERROR_LEVEL));

    expect(serialized).toContain("https://api.telegram.org/bot***/sendMessage");
    expect(serialized).not.toContain("123456:ABC-def_1");
    expect(serialized).not.toContain("ABC-def_1");
  });

  it("drain waits until all accepted alerts are sent", async () => {
    const { logger } = createMemoryLogger();
    let finishedCount = 0;
    const { transport } = createFakeTransport(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 50);
      });
      finishedCount += 1;
    });
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "one", minRepeatIntervalMs: 0 });
    sender.sendAlert({ key: "b", text: "two", minRepeatIntervalMs: 0 });

    const drained = sender.drain();

    await vi.advanceTimersByTimeAsync(200);
    await drained;

    expect(finishedCount).toBe(2);
  });

  it("drain resolves at once when nothing was sent", async () => {
    const { logger } = createMemoryLogger();
    const { transport } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    await expect(sender.drain()).resolves.toBeUndefined();
  });

  it("only logs when Telegram is not configured and warns once at creation", async () => {
    const { logger, recordList } = createMemoryLogger();
    const sender = createAlertSender({ transport: null, logger });

    expect(recordList).toHaveLength(1);
    expect(recordList[0]).toMatchObject({
      level: WARN_LEVEL,
      msg: "Telegram alerts are disabled: TELEGRAM_BOT_TOKEN is not set",
    });

    sender.sendAlert({ key: "a", text: "only log", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(recordList).toHaveLength(2);
    expect(recordList[1]).toMatchObject({ level: WARN_LEVEL, alertKey: "a", alertText: "only log" });
  });

  it("suppresses repeats without Telegram too, so the log is not flooded", async () => {
    const { logger, recordList } = createMemoryLogger();
    const sender = createAlertSender({ transport: null, logger });

    sender.sendAlert({ key: "a", text: "one", minRepeatIntervalMs: 60_000 });
    sender.sendAlert({ key: "a", text: "two", minRepeatIntervalMs: 60_000 });
    await sender.drain();

    expect(recordList.filter((record) => record.level === WARN_LEVEL && record.msg === "alert")).toHaveLength(1);
    expect(recordList.filter((record) => record.level === DEBUG_LEVEL)).toHaveLength(1);
  });

  it("uses the given transport without the disabled warning", async () => {
    const { logger, recordList } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(
      recordList.some((record) => record.msg === "Telegram alerts are disabled: TELEGRAM_BOT_TOKEN is not set"),
    ).toBe(false);
  });

  describe("retry of undelivered alerts", () => {
    it("retries a failed alert after 60 seconds and stops retrying after the success", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });

      sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
      sender.sendAlert({ key: "a", text: "Address is disabled", minRepeatIntervalMs: 0 });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(59_999);

      expect(sendText).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(2);
      expect(sendText).toHaveBeenLastCalledWith(`${buildHeader(BASE_TIME)}Address is disabled`);
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(600_000);

      expect(sendText).toHaveBeenCalledTimes(2);
    });

    it("replaces the text of a waiting alert with a new alert of the same key and sends no separate message", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });

      sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
      sender.sendAlert({ key: "a", text: "old text", minRepeatIntervalMs: 0 });
      await sender.drain();
      sender.sendAlert({ key: "a", text: "new text", minRepeatIntervalMs: 0 });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(60_000);
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(2);
      expect(sendText).toHaveBeenLastCalledWith(`${buildHeader(BASE_TIME)}new text`);

      await vi.advanceTimersByTimeAsync(600_000);

      expect(sendText).toHaveBeenCalledTimes(2);
    });

    it("keeps a text that arrived while the retry was in flight and sends it on the next retry", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });
      let finishSend: () => void = () => undefined;

      sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
      sendText.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishSend = resolve;
          }),
      );
      sender.sendAlert({ key: "a", text: "old text", minRepeatIntervalMs: 0 });
      await sender.drain();
      await vi.advanceTimersByTimeAsync(60_000);
      sender.sendAlert({ key: "a", text: "new text", minRepeatIntervalMs: 0 });
      finishSend();
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(60_000);
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(3);
      expect(sendText).toHaveBeenLastCalledWith(`${buildHeader(BASE_TIME + 60_000)}new text`);
    });

    it("retries waiting alerts one by one in the order of their first failure", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });

      sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
      sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
      sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
      sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: 0 });
      sender.sendAlert({ key: "b", text: "second", minRepeatIntervalMs: 0 });
      sender.sendAlert({ key: "c", text: "third", minRepeatIntervalMs: 0 });
      await sender.drain();
      sender.sendAlert({ key: "a", text: "first updated", minRepeatIntervalMs: 0 });
      await vi.advanceTimersByTimeAsync(60_000);
      await sender.drain();

      expect(sendText.mock.calls.map((call) => call[0])).toEqual([
        `${buildHeader(BASE_TIME)}first`,
        `${buildHeader(BASE_TIME)}second`,
        `${buildHeader(BASE_TIME)}third`,
        `${buildHeader(BASE_TIME)}first updated`,
        `${buildHeader(BASE_TIME)}second`,
        `${buildHeader(BASE_TIME)}third`,
      ]);
    });

    it("does not make drain wait for future retries", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport(() => Promise.reject(new Error("network down")));
      const sender = createAlertSender({ logger, transport });

      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(1);
    });

    it("starts no retry timer while nothing waits and does not keep the process alive with the timer", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });
      const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });
      await sender.drain();

      expect(vi.getTimerCount()).toBe(0);

      sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
      sender.sendAlert({ key: "b", text: "y", minRepeatIntervalMs: 0 });
      await sender.drain();

      const retryTimerList = setTimeoutSpy.mock.results
        .map((result) => result.value as TimerWithRef)
        .filter((timer) => typeof timer.hasRef === "function" && !timer.hasRef());

      expect(retryTimerList).toHaveLength(1);
      setTimeoutSpy.mockRestore();
    });

    it("suppresses repeats as usual after a retry succeeded", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });

      sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 3_600_000 });
      await sender.drain();
      await vi.advanceTimersByTimeAsync(60_000);
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(2);

      for (let step = 0; step < 11; step += 1) {
        vi.setSystemTime(Date.now() + 300_000);
        sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 3_600_000 });
      }

      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(2);

      vi.setSystemTime(Date.now() + 240_000);
      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 3_600_000 });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(2);

      vi.setSystemTime(Date.now() + 60_000);
      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 3_600_000 });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(3);
    });

    it("never writes the bot token to the log while retrying", async () => {
      const { logger, recordList } = createMemoryLogger();
      const { transport } = createFakeTransport(() =>
        Promise.reject(new Error("request to https://api.telegram.org/bot123456:ABC-def_1/sendMessage failed")),
      );
      const sender = createAlertSender({ logger, transport });

      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });
      await sender.drain();

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await vi.advanceTimersByTimeAsync(60_000);
        await sender.drain();
      }

      const serialized = JSON.stringify(recordList);

      expect(serialized).toContain("https://api.telegram.org/bot***/sendMessage");
      expect(serialized).not.toContain("123456:ABC-def_1");
      expect(serialized).not.toContain("ABC-def_1");
    });
  });

  describe("growing repeat interval", () => {
    async function collectSendOffsetList(
      sender: DrainableAlertSender,
      sendText: Mock<AlertTransport["sendText"]>,
      args: CollectSendOffsetListArgs,
    ): Promise<number[]> {
      const startedAt = Date.now();
      const offsetList: number[] = [];

      for (let offsetMs = 0; offsetMs <= args.durationMs; offsetMs += args.stepMs) {
        const countBefore = sendText.mock.calls.length;

        sender.sendAlert({ key: args.key, text: "x", minRepeatIntervalMs: args.baseIntervalMs });
        await sender.drain();

        if (sendText.mock.calls.length > countBefore) {
          offsetList.push(offsetMs);
        }

        vi.setSystemTime(startedAt + offsetMs + args.stepMs);
      }

      return offsetList;
    }

    it("sends at 0, 1, 5 and 21 minutes and then once per hour for a stream every 5 seconds over three hours", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });

      const offsetList = await collectSendOffsetList(sender, sendText, {
        key: "a",
        baseIntervalMs: 60_000,
        stepMs: 5000,
        durationMs: 10_800_000,
      });

      expect(offsetList).toEqual([0, 60_000, 300_000, 1_260_000, 4_860_000, 8_460_000]);
    });

    it("starts the series again after more than 2 minutes without alerts of the key", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });
      const startedAt = Date.now();

      await collectSendOffsetList(sender, sendText, {
        key: "a",
        baseIntervalMs: 60_000,
        stepMs: 5000,
        durationMs: 300_000,
      });

      expect(sendText).toHaveBeenCalledTimes(3);

      vi.setSystemTime(startedAt + 300_000 + 120_001);
      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 60_000 });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(4);

      vi.setSystemTime(Date.now() + 59_999);
      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 60_000 });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(4);

      vi.setSystemTime(Date.now() + 1);
      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 60_000 });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(5);
    });

    it("counts a suppressed alert as an arrival, so a steady stream keeps the series alive", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });

      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 3_600_000 });

      for (let step = 0; step < 4; step += 1) {
        vi.setSystemTime(Date.now() + 590_000);
        sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 3_600_000 });
      }

      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(1);
    });

    it("keeps series of different keys independent", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });

      await collectSendOffsetList(sender, sendText, {
        key: "a",
        baseIntervalMs: 60_000,
        stepMs: 5000,
        durationMs: 300_000,
      });

      expect(sendText).toHaveBeenCalledTimes(3);

      sender.sendAlert({ key: "b", text: "other", minRepeatIntervalMs: 60_000 });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(4);

      vi.setSystemTime(Date.now() + 60_000);
      sender.sendAlert({ key: "b", text: "other", minRepeatIntervalMs: 60_000 });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(5);
    });

    it("does not grow a base interval of one hour", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });

      const offsetList = await collectSendOffsetList(sender, sendText, {
        key: "a",
        baseIntervalMs: 3_600_000,
        stepMs: 300_000,
        durationMs: 10_800_000,
      });

      expect(offsetList).toEqual([0, 3_600_000, 7_200_000, 10_800_000]);
    });

    it("keeps a base interval above one hour as it is", async () => {
      const { logger } = createMemoryLogger();
      const { transport, sendText } = createFakeTransport();
      const sender = createAlertSender({ logger, transport });

      const offsetList = await collectSendOffsetList(sender, sendText, {
        key: "a",
        baseIntervalMs: 7_200_000,
        stepMs: 300_000,
        durationMs: 14_400_000,
      });

      expect(offsetList).toEqual([0, 7_200_000, 14_400_000]);
    });
  });
});
