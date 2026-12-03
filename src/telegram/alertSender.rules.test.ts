import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { formatUtcTimestamp } from "../shared/time.js";
import { createAlertSender } from "./alertSender.js";
import {
  advanceTo,
  createScriptedTransport,
  listDeliveredOffsetList,
  listFailedOffsetList,
  runAlertStream,
} from "./alertSender.rules.testHelper.js";

const START_TIME = 1_795_850_000_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

function buildHeader(timeMs: number): string {
  return `[oi-parser-binance] ${formatUtcTimestamp(timeMs)}\n`;
}

function createSenderWithTransport() {
  const { logger } = createMemoryLogger();
  const scripted = createScriptedTransport();
  const sender = createAlertSender({ logger, transport: scripted.transport });

  return { sender, ...scripted };
}

describe("alert sender repeat rules", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("series reset", () => {
    it("sends at once a new trouble that starts after a quiet gap longer than two minutes", async () => {
      const { sender, attemptList } = createSenderWithTransport();

      await runAlertStream({
        sender,
        key: "database-write-failed",
        baseIntervalMs: MINUTE_MS,
        stepMs: 5000,
        fromMs: 0,
        toMs: 6 * MINUTE_MS,
        startedAt: START_TIME,
      });
      await runAlertStream({
        sender,
        key: "database-write-failed",
        baseIntervalMs: MINUTE_MS,
        stepMs: 5000,
        fromMs: 12 * MINUTE_MS,
        toMs: 20 * MINUTE_MS,
        startedAt: START_TIME,
      });

      expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([
        0,
        MINUTE_MS,
        5 * MINUTE_MS,
        12 * MINUTE_MS,
        13 * MINUTE_MS,
        17 * MINUTE_MS,
      ]);
    });

    it("does not reset the series after a quiet gap of 100 seconds", async () => {
      const { sender, attemptList } = createSenderWithTransport();

      for (const offsetMs of [0, 100_000, 161_000]) {
        await advanceTo({ targetMs: START_TIME + offsetMs, sender });
        sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: MINUTE_MS });
        await sender.drain();
      }

      expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([0, 100_000]);
    });

    it("never resets the series earlier than after two minutes even for a short base interval", async () => {
      const { sender, attemptList } = createSenderWithTransport();

      for (const offsetMs of [0, 10_000, 35_000]) {
        await advanceTo({ targetMs: START_TIME + offsetMs, sender });
        sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 10_000 });
        await sender.drain();
      }

      expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([0, 10_000]);
    });

    it("does not reset the series after a quiet gap of exactly two minutes", async () => {
      const { sender, attemptList } = createSenderWithTransport();

      for (const offsetMs of [0, 120_000, 181_000]) {
        await advanceTo({ targetMs: START_TIME + offsetMs, sender });
        sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: MINUTE_MS });
        await sender.drain();
      }

      expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([0, 120_000]);
    });

    it("resets the series after a quiet gap of 121 seconds", async () => {
      const { sender, attemptList } = createSenderWithTransport();

      for (const offsetMs of [0, 121_000, 182_000]) {
        await advanceTo({ targetMs: START_TIME + offsetMs, sender });
        sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: MINUTE_MS });
        await sender.drain();
      }

      expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([0, 121_000, 182_000]);
    });

    it("sends once per hour for a base interval of one hour whether alerts come every 5 or every 30 minutes", async () => {
      for (const stepMs of [5 * MINUTE_MS, 30 * MINUTE_MS]) {
        vi.setSystemTime(START_TIME);

        const { sender, attemptList } = createSenderWithTransport();

        await runAlertStream({
          sender,
          key: "disk-space",
          baseIntervalMs: HOUR_MS,
          stepMs,
          fromMs: 0,
          toMs: 3 * HOUR_MS,
          startedAt: START_TIME,
        });

        expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([0, HOUR_MS, 2 * HOUR_MS, 3 * HOUR_MS]);
      }
    });

    it("keeps the series for twice the base interval of the alert", async () => {
      const { sender, attemptList } = createSenderWithTransport();

      for (const offsetMs of [0, 31 * MINUTE_MS, 90 * MINUTE_MS]) {
        await advanceTo({ targetMs: START_TIME + offsetMs, sender });
        sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 30 * MINUTE_MS });
        await sender.drain();
      }

      expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([0, 31 * MINUTE_MS]);
    });
  });

  describe("undelivered alerts", () => {
    it("retries a one-off alert 30 times a minute apart, then every 10 minutes, and delivers it late with the raised time", async () => {
      const { sender, attemptList, setAvailable } = createSenderWithTransport();
      const raisedAt = START_TIME + MINUTE_MS;

      setAvailable(false);
      await advanceTo({ targetMs: raisedAt, sender });
      sender.sendAlert({ key: "disabled", text: "Address is disabled", minRepeatIntervalMs: 0 });
      await sender.drain();
      await advanceTo({ targetMs: START_TIME + 125 * MINUTE_MS, sender });
      setAvailable(true);
      await advanceTo({ targetMs: START_TIME + 135 * MINUTE_MS, sender });

      const expectedFailedOffsetList = [
        ...Array.from({ length: 30 }, (_unused, index) => (1 + index) * MINUTE_MS),
        ...Array.from({ length: 9 }, (_unused, index) => (1 + 39 + index * 10) * MINUTE_MS),
      ];

      expect(listFailedOffsetList(attemptList, START_TIME)).toEqual(expectedFailedOffsetList);
      expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([(1 + 129) * MINUTE_MS]);
      expect(attemptList.at(-1)?.text).toBe(
        `${buildHeader(raisedAt)}Address is disabled (delivered at ${formatUtcTimestamp(START_TIME + 130 * MINUTE_MS)})`,
      );
      expect(vi.getTimerCount()).toBe(0);
    });

    it("does not add the raised time to a delivery that is not late", async () => {
      const { sender, attemptList, setAvailable } = createSenderWithTransport();

      setAvailable(false);
      sender.sendAlert({ key: "a", text: "x", minRepeatIntervalMs: 0 });
      await sender.drain();
      setAvailable(true);
      await advanceTo({ targetMs: START_TIME + MINUTE_MS, sender });

      expect(attemptList.at(-1)).toMatchObject({ isDelivered: true, text: `${buildHeader(START_TIME)}x` });
    });

    it("delivers the latest text of a lasting trouble soon after the recovery and does not grow the series while down", async () => {
      const { sender, attemptList, setAvailable } = createSenderWithTransport();

      setAvailable(false);

      const streamArgs = {
        sender,
        key: "database-write-failed",
        baseIntervalMs: MINUTE_MS,
        stepMs: 5000,
        startedAt: START_TIME,
        buildText: (offsetMs: number) => `trouble ${String(offsetMs)}`,
      };

      await runAlertStream({ ...streamArgs, fromMs: 0, toMs: 2 * HOUR_MS - 5000 });
      setAvailable(true);
      await runAlertStream({ ...streamArgs, fromMs: 2 * HOUR_MS, toMs: 135 * MINUTE_MS });

      const deliveredList = attemptList.filter((attempt) => attempt.isDelivered);

      expect(listDeliveredOffsetList(attemptList, START_TIME)).toEqual([
        129 * MINUTE_MS,
        130 * MINUTE_MS,
        134 * MINUTE_MS,
      ]);
      expect(deliveredList[0]?.text).toBe(
        `${buildHeader(START_TIME + 129 * MINUTE_MS - 5000)}trouble ${String(129 * MINUTE_MS - 5000)}`,
      );
      expect(deliveredList[1]?.text).toBe(
        `${buildHeader(START_TIME + 130 * MINUTE_MS)}trouble ${String(130 * MINUTE_MS)}`,
      );
    });

    it("replaces the text of a waiting alert and sends no separate message", async () => {
      const { sender, sendText, setAvailable } = createSenderWithTransport();

      setAvailable(false);
      sender.sendAlert({ key: "a", text: "old", minRepeatIntervalMs: MINUTE_MS });
      await sender.drain();
      sender.sendAlert({ key: "a", text: "newer", minRepeatIntervalMs: MINUTE_MS });
      sender.sendAlert({ key: "a", text: "newest", minRepeatIntervalMs: MINUTE_MS });
      await sender.drain();

      expect(sendText).toHaveBeenCalledTimes(1);

      setAvailable(true);
      await advanceTo({ targetMs: START_TIME + MINUTE_MS, sender });

      expect(sendText).toHaveBeenCalledTimes(2);
      expect(sendText).toHaveBeenLastCalledWith(`${buildHeader(START_TIME)}newest`);
    });

    it("keeps no more waiting alerts than there are keys after 10 000 calls while Telegram is down", async () => {
      const { sender, sendText, setAvailable } = createSenderWithTransport();

      setAvailable(false);

      for (let callIndex = 0; callIndex < 10_000; callIndex += 1) {
        sender.sendAlert({
          key: `key-${String(callIndex % 20)}`,
          text: `call ${String(callIndex)}`,
          minRepeatIntervalMs: 0,
        });
        await sender.drain();
        vi.setSystemTime(START_TIME + callIndex * 1000);
      }

      expect(sendText).toHaveBeenCalledTimes(20);

      const countBeforeRetry = sendText.mock.calls.length;

      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      await sender.drain();

      expect(sendText.mock.calls.length - countBeforeRetry).toBe(20);
    });
  });
});
