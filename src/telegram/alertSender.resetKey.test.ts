import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { formatUtcTimestamp } from "../shared/time.js";
import { createAlertSender } from "./alertSender.js";
import type { AlertTransport } from "./alertSender.types.js";

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const BASE_TIME = 1_795_850_000_000;

function buildHeader(timeMs: number): string {
  return `[oi-parser-binance] ${formatUtcTimestamp(timeMs)}\n`;
}

function createFakeTransport(implementation?: (text: string) => Promise<void>) {
  const sendText = vi.fn(implementation ?? (() => Promise.resolve()));
  const transport: AlertTransport = { sendText };

  return { transport, sendText };
}

describe("alert sender key reset", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("lets the next alert of the key through at once although the repeat interval has not passed", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: HOUR_MS });
    await sender.drain();
    sender.sendAlert({ key: "a", text: "suppressed", minRepeatIntervalMs: HOUR_MS });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(1);

    sender.resetKey("a");
    sender.sendAlert({ key: "a", text: "second", minRepeatIntervalMs: HOUR_MS });
    await sender.drain();

    expect(sendText.mock.calls.map((call) => call[0])).toEqual([
      `${buildHeader(BASE_TIME)}first`,
      `${buildHeader(BASE_TIME)}second`,
    ]);
  });

  it("forgets the growth of the repeat interval: the series starts again from the base interval", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    for (let step = 0; step < 3; step += 1) {
      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: MINUTE_MS });
      await sender.drain();
      await vi.advanceTimersByTimeAsync(computeGrownIntervalMs(step));
    }

    expect(sendText).toHaveBeenCalledTimes(3);

    sender.resetKey("a");
    sender.sendAlert({ key: "a", text: "after reset", minRepeatIntervalMs: MINUTE_MS });
    await sender.drain();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    sender.sendAlert({ key: "a", text: "after one base interval", minRepeatIntervalMs: MINUTE_MS });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(5);
  });

  it("does not touch the state of other keys", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sender.sendAlert({ key: "a", text: "a1", minRepeatIntervalMs: HOUR_MS });
    sender.sendAlert({ key: "b", text: "b1", minRepeatIntervalMs: HOUR_MS });
    await sender.drain();
    sender.resetKey("a");
    sender.sendAlert({ key: "b", text: "b2", minRepeatIntervalMs: HOUR_MS });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
  });

  it("is harmless for a key that was never used", () => {
    const { logger } = createMemoryLogger();
    const { transport } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    expect(() => {
      sender.resetKey("never-used");
    }).not.toThrow();
  });

  it("retries an undelivered alert of the key that waits for a retry", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
    sender.sendAlert({ key: "a", text: "stale", minRepeatIntervalMs: 0 });
    await sender.drain();
    sender.resetKey("a");
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
  });

  it("keeps an undelivered alert of the key after the reset and delivers it late with the raised time", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });

    sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
    sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
    sender.sendAlert({ key: "a", text: "stale", minRepeatIntervalMs: 0 });
    await sender.drain();
    sender.resetKey("a");
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(3);
    expect(sendText).toHaveBeenLastCalledWith(
      `${buildHeader(BASE_TIME)}stale (delivered at ${formatUtcTimestamp(BASE_TIME + 2 * MINUTE_MS)})`,
    );
  });

  it("does not interrupt a send that is already running", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });
    let finishSend: () => void = () => undefined;

    sendText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishSend = resolve;
        }),
    );
    sender.sendAlert({ key: "a", text: "running", minRepeatIntervalMs: HOUR_MS });
    await vi.advanceTimersByTimeAsync(0);
    sender.resetKey("a");
    finishSend();
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledWith(`${buildHeader(BASE_TIME)}running`);

    sender.sendAlert({ key: "a", text: "next episode", minRepeatIntervalMs: HOUR_MS });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
  });

  it("does not count a retry that finished after the reset as a success of the new series", async () => {
    const { logger } = createMemoryLogger();
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger, transport });
    let finishRetry: () => void = () => undefined;

    sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
    sendText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishRetry = resolve;
        }),
    );
    sender.sendAlert({ key: "a", text: "old episode", minRepeatIntervalMs: HOUR_MS });
    await sender.drain();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    sender.resetKey("a");
    finishRetry();
    await sender.drain();
    sender.sendAlert({ key: "a", text: "new episode", minRepeatIntervalMs: HOUR_MS });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(3);
    expect(sendText).toHaveBeenLastCalledWith(`${buildHeader(BASE_TIME + MINUTE_MS)}new episode`);
  });
});

function computeGrownIntervalMs(step: number): number {
  return MINUTE_MS * 4 ** step;
}
