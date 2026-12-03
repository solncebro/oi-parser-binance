import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { formatUtcTimestamp } from "../shared/time.js";
import { createAlertSender } from "./alertSender.js";
import type { AlertTransport } from "./alertSender.types.js";

const BASE_TIME = 1_795_850_000_000;
const SECOND_MS = 1000;
const MINUTE_MS = 60_000;
const HEADER_PATTERN = /^\[oi-parser-binance\] \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\n/;

function createFakeTransport() {
  const sendText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  const transport: AlertTransport = { sendText };

  return { transport, sendText };
}

function buildHeader(timeMs: number): string {
  return `[oi-parser-binance] ${formatUtcTimestamp(timeMs)}\n`;
}

describe("alert message timestamp", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("puts the time of the call in the header of an alert without an event time", async () => {
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

    sender.sendAlert({ key: "a", text: "Something happened", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(sendText.mock.calls).toEqual([[`[oi-parser-binance] ${formatUtcTimestamp(BASE_TIME)}\nSomething happened`]]);
  });

  it("puts the event time in the header and adds no delivery time when the event is 10 s old", async () => {
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

    sender.sendAlert({
      key: "a",
      text: "Something happened",
      minRepeatIntervalMs: 0,
      occurredAtMs: BASE_TIME - 10 * SECOND_MS,
    });
    await sender.drain();

    expect(sendText.mock.calls).toEqual([[`${buildHeader(BASE_TIME - 10 * SECOND_MS)}Something happened`]]);
  });

  it("puts the event time in the header and adds the delivery time when the event is over 60 s old", async () => {
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

    sender.sendAlert({
      key: "a",
      text: "Something happened",
      minRepeatIntervalMs: 0,
      occurredAtMs: BASE_TIME - 61 * SECOND_MS,
    });
    await sender.drain();

    expect(sendText.mock.calls).toEqual([
      [`${buildHeader(BASE_TIME - 61 * SECOND_MS)}Something happened (delivered at ${formatUtcTimestamp(BASE_TIME)})`],
    ]);
  });

  it("keeps the time of the first call in the header of a retry that succeeds after more than a minute", async () => {
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

    sendText.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          setTimeout(() => {
            reject(new Error("network down"));
          }, 5 * SECOND_MS);
        }),
    );
    sender.sendAlert({ key: "a", text: "Something happened", minRepeatIntervalMs: 0 });

    const firstDrain = sender.drain();

    await vi.advanceTimersByTimeAsync(5 * SECOND_MS);
    await firstDrain;
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText).toHaveBeenLastCalledWith(
      `${buildHeader(BASE_TIME)}Something happened (delivered at ${formatUtcTimestamp(BASE_TIME + MINUTE_MS + 5 * SECOND_MS)})`,
    );
  });

  it("sends the new text with the time of the new alert when it replaces a text that waits for a retry", async () => {
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

    sendText.mockImplementationOnce(() => Promise.reject(new Error("network down")));
    sender.sendAlert({ key: "a", text: "old text", minRepeatIntervalMs: 0 });
    await sender.drain();
    await vi.advanceTimersByTimeAsync(30 * SECOND_MS);
    sender.sendAlert({ key: "a", text: "new text", minRepeatIntervalMs: 0 });
    await sender.drain();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText).toHaveBeenLastCalledWith(`${buildHeader(BASE_TIME + 30 * SECOND_MS)}new text`);
  });

  it("gives every sent text the header with the UTC time", async () => {
    const { transport, sendText } = createFakeTransport();
    const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

    sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: 60_000 });
    sender.sendAlert({ key: "b", text: "routine", minRepeatIntervalMs: 0, isRoutine: true });
    sender.sendAlert({ key: "c", text: "no interval", minRepeatIntervalMs: 0 });
    sender.sendAlert({ key: "d", text: "old event", minRepeatIntervalMs: 0, occurredAtMs: BASE_TIME - 5 * MINUTE_MS });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(4);

    for (const call of sendText.mock.calls) {
      expect(call[0]).toMatch(HEADER_PATTERN);
    }
  });
});
