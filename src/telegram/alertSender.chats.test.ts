import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { createAlertSender } from "./alertSender.js";
import type { AlertTransport } from "./alertSender.types.js";
import { ChatDeliveryError } from "./chatDeliveryError.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const CHAT_ID_LIST = ["1", "2"];
const HEADER_PATTERN = /^\[oi-parser-binance\] \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\n/;

function createChatTransport() {
  const failingChatIdSet = new Set<string>();
  const deliveredList: string[] = [];
  const sendText = vi.fn((text: string, chatIdList?: string[]): Promise<void> => {
    const targetChatIdList = chatIdList ?? CHAT_ID_LIST;
    const failedChatIdList = targetChatIdList.filter((chatId) => failingChatIdSet.has(chatId));

    for (const chatId of targetChatIdList.filter((targetChatId) => !failingChatIdSet.has(targetChatId))) {
      deliveredList.push(`${chatId}: ${text.replace(HEADER_PATTERN, "")}`);
    }

    if (failedChatIdList.length === 0) {
      return Promise.resolve();
    }

    return Promise.reject(
      new ChatDeliveryError({
        message: `Failed to send to ${String(failedChatIdList.length)} of ${String(targetChatIdList.length)} chats`,
        failedChatIdList,
        deliveredChatCount: targetChatIdList.length - failedChatIdList.length,
      }),
    );
  });
  const transport: AlertTransport = { sendText };

  return { transport, sendText, failingChatIdSet, deliveredList };
}

describe("alert sender with several chats", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_795_850_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries only the chat that refused", async () => {
    const { transport, sendText, failingChatIdSet, deliveredList } = createChatTransport();
    const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

    failingChatIdSet.add("2");
    sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: HOUR_MS });
    await sender.drain();
    failingChatIdSet.clear();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText.mock.calls[1]?.[1]).toEqual(["2"]);
    expect(deliveredList).toEqual(["1: first", "2: first"]);

    await vi.advanceTimersByTimeAsync(10 * MINUTE_MS);
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
  });

  it("counts the alert as delivered when one chat accepted it", async () => {
    const { transport, failingChatIdSet } = createChatTransport();
    const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });
    const onDelivered = vi.fn();

    failingChatIdSet.add("2");
    sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: HOUR_MS }, onDelivered);
    await sender.drain();

    expect(onDelivered).toHaveBeenCalledTimes(1);

    failingChatIdSet.clear();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await sender.drain();

    expect(onDelivered).toHaveBeenCalledTimes(1);
  });

  it("sends a new alert of the same key to the other chats while one chat waits for a retry", async () => {
    const { transport, sendText, failingChatIdSet, deliveredList } = createChatTransport();
    const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

    failingChatIdSet.add("2");
    sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: 0 });
    await sender.drain();

    sender.sendAlert({ key: "a", text: "second", minRepeatIntervalMs: 0 });
    await sender.drain();

    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText.mock.calls[1]?.length).toBe(1);
    expect(deliveredList).toEqual(["1: first", "1: second"]);
  });
});
