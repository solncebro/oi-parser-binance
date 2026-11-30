import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { AlertDecisionEnum } from "../shared/oiParser.types.js";
import { createAlertSender } from "./alertSender.js";
import type { AlertTransport } from "./alertSender.types.js";

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const PREFIX = "[oi-parser-binance] ";

function createSlowTransport(delayMs: number) {
  const deliveredList: string[] = [];
  const state = { isDown: false };
  const sendText = vi.fn(async (text: string): Promise<void> => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, delayMs);
    });

    if (state.isDown) {
      throw new Error("telegram unavailable");
    }

    deliveredList.push(text.replace(PREFIX, ""));
  });
  const transport: AlertTransport = { sendText };

  return { transport, sendText, deliveredList, state };
}

describe("alert sender decisions and key generations", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_795_850_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("decision returned by sendAlert", () => {
    it("returns sent for an alert that goes out and suppressed for its repeat inside the interval", async () => {
      const { transport } = createSlowTransport(0);
      const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

      expect(sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: HOUR_MS })).toBe(AlertDecisionEnum.Sent);

      await vi.advanceTimersByTimeAsync(0);

      expect(sender.sendAlert({ key: "a", text: "second", minRepeatIntervalMs: HOUR_MS })).toBe(
        AlertDecisionEnum.Suppressed,
      );
    });

    it("returns suppressed while the same alert is still being sent", () => {
      const { transport } = createSlowTransport(5000);
      const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

      sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: HOUR_MS });

      expect(sender.sendAlert({ key: "a", text: "second", minRepeatIntervalMs: HOUR_MS })).toBe(
        AlertDecisionEnum.Suppressed,
      );
    });

    it("returns suppressed when the key waits for a retry, even with a zero interval", async () => {
      const { transport, state } = createSlowTransport(0);
      const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

      state.isDown = true;
      sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: 0 });
      await vi.advanceTimersByTimeAsync(0);
      await sender.drain();

      expect(sender.sendAlert({ key: "a", text: "second", minRepeatIntervalMs: 0 })).toBe(AlertDecisionEnum.Suppressed);
    });

    it("returns sent again after the key was reset", async () => {
      const { transport } = createSlowTransport(0);
      const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

      sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: HOUR_MS });
      await vi.advanceTimersByTimeAsync(0);
      sender.resetKey("a");

      expect(sender.sendAlert({ key: "a", text: "second", minRepeatIntervalMs: HOUR_MS })).toBe(AlertDecisionEnum.Sent);
    });

    it("returns sent when there is no Telegram and the alert only goes to the log", () => {
      const sender = createAlertSender({ transport: null, logger: createMemoryLogger().logger });

      expect(sender.sendAlert({ key: "a", text: "first", minRepeatIntervalMs: HOUR_MS })).toBe(AlertDecisionEnum.Sent);
      expect(sender.sendAlert({ key: "a", text: "again", minRepeatIntervalMs: HOUR_MS })).toBe(
        AlertDecisionEnum.Suppressed,
      );
    });
  });

  describe("reset of a key whose alert waits in the send queue", () => {
    it("drops the old alert and delivers the first alert of the next episode", async () => {
      const { transport, deliveredList } = createSlowTransport(5000);
      const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

      sender.sendAlert({ key: "other", text: "other", minRepeatIntervalMs: MINUTE_MS });
      sender.sendAlert({ key: "k", text: "episode 1", minRepeatIntervalMs: MINUTE_MS });
      sender.resetKey("k");
      sender.sendAlert({ key: "resolved:k", text: "Resolved k", minRepeatIntervalMs: 0, isRoutine: true });
      await vi.advanceTimersByTimeAsync(20_000);
      sender.sendAlert({ key: "k", text: "episode 2", minRepeatIntervalMs: MINUTE_MS });
      await vi.advanceTimersByTimeAsync(20_000);
      await sender.drain();

      expect(deliveredList).toEqual(["other", "Resolved k", "episode 2"]);
    });

    it("does not deliver the old alert after the recovery when Telegram was unavailable", async () => {
      const { transport, deliveredList, state } = createSlowTransport(1000);
      const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

      state.isDown = true;
      sender.sendAlert({ key: "other", text: "other", minRepeatIntervalMs: MINUTE_MS });
      sender.sendAlert({ key: "k", text: "episode 1", minRepeatIntervalMs: MINUTE_MS });
      sender.resetKey("k");
      await vi.advanceTimersByTimeAsync(5000);
      state.isDown = false;
      sender.sendAlert({ key: "resolved:k", text: "Resolved k", minRepeatIntervalMs: 0, isRoutine: true });
      await vi.advanceTimersByTimeAsync(300_000);
      await sender.drain();

      expect(deliveredList.some((text) => text.includes("episode 1"))).toBe(false);
      expect(deliveredList[0]).toBe("Resolved k");
    });

    it("does not create a retry for a send that fails after the key was reset", async () => {
      const { transport, deliveredList, state } = createSlowTransport(5000);
      const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

      state.isDown = true;
      sender.sendAlert({ key: "k", text: "episode 1", minRepeatIntervalMs: MINUTE_MS });
      await vi.advanceTimersByTimeAsync(1000);
      sender.resetKey("k");
      await vi.advanceTimersByTimeAsync(10_000);
      state.isDown = false;
      await vi.advanceTimersByTimeAsync(600_000);
      await sender.drain();

      expect(deliveredList).toEqual([]);
    });

    it("keeps suppressing a repeat of the new episode while its own send is running", async () => {
      const { transport } = createSlowTransport(5000);
      const sender = createAlertSender({ logger: createMemoryLogger().logger, transport });

      sender.sendAlert({ key: "k", text: "episode 1", minRepeatIntervalMs: HOUR_MS });
      await vi.advanceTimersByTimeAsync(1000);
      sender.resetKey("k");
      sender.sendAlert({ key: "k", text: "episode 2", minRepeatIntervalMs: HOUR_MS });
      await vi.advanceTimersByTimeAsync(4500);

      expect(sender.sendAlert({ key: "k", text: "episode 2 again", minRepeatIntervalMs: HOUR_MS })).toBe(
        AlertDecisionEnum.Suppressed,
      );
    });
  });
});
