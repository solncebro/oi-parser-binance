import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AlertDecisionEnum } from "../shared/oiParser.types.js";
import { formatUtcTimestamp } from "../shared/time.js";
import { createProblemTracker } from "./problemTracker.js";
import { createRecordingAlertSender } from "./problemTracker.testHelper.js";
import type { RecordingAlertSender } from "./problemTracker.testHelper.types.js";
import type { Problem, ProblemTracker } from "./problemTracker.types.js";

const START_TIME = 1_795_850_000_000;
const START_TEXT = formatUtcTimestamp(START_TIME);
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const RESET_AFTER_EPISODE_MS = 30 * MINUTE_MS;

function createProblem(overrides: Partial<Problem>): Problem {
  return {
    key: "disk-space",
    title: "Low disk space",
    text: "Disk free space is 10.0% (limit 20%)",
    confirmMs: 0,
    alert: { key: "disk-space", text: "Disk free space is 10.0% (limit 20%)", minRepeatIntervalMs: HOUR_MS },
    ...overrides,
  };
}

describe("createProblemTracker", () => {
  let sender: RecordingAlertSender;
  let tracker: ProblemTracker;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START_TIME);
    sender = createRecordingAlertSender();
    tracker = createProblemTracker({ alertSender: sender });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("raise", () => {
    it("sends the given alert unchanged and makes the problem active", () => {
      const problem = createProblem({});

      tracker.raise(problem);

      expect(sender.sendAlert.mock.calls).toEqual([[problem.alert, expect.any(Function)]]);
      expect(tracker.getActiveProblemList()).toEqual([
        { key: "disk-space", title: "Low disk space", text: problem.text, sinceMs: START_TIME },
      ]);
    });

    it("sends the alert on every call but records one raised event and keeps the first start time", () => {
      tracker.raise(createProblem({}));
      vi.setSystemTime(START_TIME + 5000);
      tracker.raise(createProblem({}));

      expect(sender.sendAlert).toHaveBeenCalledTimes(2);
      expect(tracker.getRecentEventList(10)).toEqual([
        { atMs: START_TIME, kind: "raised", key: "disk-space", title: "Low disk space", durationMs: null },
      ]);
      expect(tracker.getActiveProblemList()[0]?.sinceMs).toBe(START_TIME);
    });

    it("keeps the latest text of an active problem", () => {
      tracker.raise(createProblem({ text: "first" }));
      tracker.raise(createProblem({ text: "second" }));

      expect(tracker.getActiveProblemList().map((problem) => problem.text)).toEqual(["second"]);
    });
  });

  describe("clear", () => {
    it("does nothing for a problem that is not active", () => {
      tracker.clear("disk-space");

      expect(sender.sendAlert).not.toHaveBeenCalled();
      expect(sender.resetKey).not.toHaveBeenCalled();
      expect(tracker.getRecentEventList(10)).toEqual([]);
    });

    it("resolves at once when the confirmation time is zero: one routine alert, one event, no key reset for a short episode", () => {
      tracker.raise(createProblem({}));
      sender.sendAlert.mockClear();
      vi.setSystemTime(START_TIME + 42_000);
      tracker.clear("disk-space");

      expect(sender.sendAlert.mock.calls).toEqual([
        [
          {
            key: "resolved:disk-space",
            text: `Resolved: Low disk space (since ${START_TEXT}, lasted 42 s)`,
            minRepeatIntervalMs: 0,
            isRoutine: true,
            occurredAtMs: START_TIME + 42_000,
          },
        ],
      ]);
      expect(sender.resetKey).not.toHaveBeenCalled();
      expect(tracker.getActiveProblemList()).toEqual([]);
      expect(tracker.getRecentEventList(10)[0]).toEqual({
        atMs: START_TIME + 42_000,
        kind: "resolved",
        key: "disk-space",
        title: "Low disk space",
        durationMs: 42_000,
      });
    });

    it("resolves only after the norm held continuously for the confirmation time", () => {
      tracker.raise(createProblem({ confirmMs: 60_000 }));
      sender.sendAlert.mockClear();
      vi.setSystemTime(START_TIME + 10_000);
      tracker.clear("disk-space");
      vi.setSystemTime(START_TIME + 69_999);
      tracker.clear("disk-space");

      expect(sender.sendAlert).not.toHaveBeenCalled();
      expect(tracker.getActiveProblemList()).toHaveLength(1);

      vi.setSystemTime(START_TIME + 70_000);
      tracker.clear("disk-space");

      expect(sender.sendAlert).toHaveBeenCalledTimes(1);
      expect(sender.sendAlert.mock.calls[0]?.[0].text).toBe(
        `Resolved: Low disk space (since ${START_TEXT}, lasted 1 min)`,
      );
      expect(tracker.getActiveProblemList()).toEqual([]);
    });

    it("does not restart the confirmation countdown on a repeated clear", () => {
      tracker.raise(createProblem({ confirmMs: 60_000 }));
      tracker.clear("disk-space");
      vi.setSystemTime(START_TIME + 30_000);
      tracker.clear("disk-space");
      vi.setSystemTime(START_TIME + 60_000);
      tracker.clear("disk-space");

      expect(tracker.getActiveProblemList()).toEqual([]);
    });

    it("restarts the countdown when the problem is raised again during confirmation, with no recovery message", () => {
      tracker.raise(createProblem({ confirmMs: 60_000 }));
      tracker.clear("disk-space");
      vi.setSystemTime(START_TIME + 30_000);
      tracker.raise(createProblem({ confirmMs: 60_000 }));
      vi.setSystemTime(START_TIME + 40_000);
      tracker.clear("disk-space");
      vi.setSystemTime(START_TIME + 99_999);
      tracker.clear("disk-space");

      expect(sender.sendAlert.mock.calls.map(([alert]) => alert.key)).toEqual(["disk-space", "disk-space"]);
      expect(tracker.getActiveProblemList()).toHaveLength(1);
      expect(tracker.getRecentEventList(10).map((event) => event.kind)).toEqual(["raised"]);

      vi.setSystemTime(START_TIME + 100_000);
      tracker.clear("disk-space");

      expect(sender.sendAlert.mock.calls.map(([alert]) => alert.key)).toEqual([
        "disk-space",
        "disk-space",
        "resolved:disk-space",
      ]);
    });

    it("keeps problems with different keys independent", () => {
      tracker.raise(createProblem({}));
      tracker.raise(
        createProblem({
          key: "clock-drift",
          title: "Clock drift",
          alert: { key: "clock-drift", text: "drift", minRepeatIntervalMs: HOUR_MS },
        }),
      );
      tracker.clear("clock-drift");

      expect(tracker.getActiveProblemList().map((problem) => problem.key)).toEqual(["disk-space"]);
      expect(sender.sendAlert.mock.calls.map(([alert]) => alert.key)).toEqual([
        "disk-space",
        "clock-drift",
        "resolved:clock-drift",
      ]);
    });

    it("lets a new episode start after a resolved one with a new start time", () => {
      tracker.raise(createProblem({}));
      tracker.clear("disk-space");
      vi.setSystemTime(START_TIME + 10_000);
      tracker.raise(createProblem({}));

      expect(tracker.getActiveProblemList()[0]?.sinceMs).toBe(START_TIME + 10_000);
      expect(tracker.getRecentEventList(10).map((event) => event.kind)).toEqual(["raised", "resolved", "raised"]);
    });

    it("resets every alert key used during the episode, not only the problem key", () => {
      const spec = { key: "address:10.0.0.2", title: "Address 10.0.0.2 paused", confirmMs: 0 };

      tracker.raise({
        ...spec,
        text: "a",
        alert: { key: "address:10.0.0.2:rateLimited", text: "a", minRepeatIntervalMs: 60_000 },
      });
      tracker.raise({
        ...spec,
        text: "b",
        alert: { key: "address:10.0.0.2:banned", text: "b", minRepeatIntervalMs: 60_000 },
      });
      vi.setSystemTime(START_TIME + RESET_AFTER_EPISODE_MS);
      tracker.clear("address:10.0.0.2");

      expect(sender.resetKey.mock.calls.map(([key]) => key).sort()).toEqual([
        "address:10.0.0.2:banned",
        "address:10.0.0.2:rateLimited",
      ]);
    });

    it("does not reset the keys of an earlier episode after a new one", () => {
      tracker.raise(
        createProblem({
          key: "address:10.0.0.2",
          alert: { key: "address:10.0.0.2:rateLimited", text: "a", minRepeatIntervalMs: 60_000 },
        }),
      );
      vi.setSystemTime(START_TIME + RESET_AFTER_EPISODE_MS);
      tracker.clear("address:10.0.0.2");
      sender.resetKey.mockClear();
      tracker.raise(
        createProblem({
          key: "address:10.0.0.2",
          alert: { key: "address:10.0.0.2:banned", text: "b", minRepeatIntervalMs: 60_000 },
        }),
      );
      vi.setSystemTime(START_TIME + 2 * RESET_AFTER_EPISODE_MS);
      tracker.clear("address:10.0.0.2");

      expect(sender.resetKey.mock.calls).toEqual([["address:10.0.0.2:banned"]]);
    });
  });

  describe("announced episodes", () => {
    it("sends no recovery when every alert of the episode was suppressed, but still records the event", () => {
      sender.sendAlert.mockReturnValue(AlertDecisionEnum.Suppressed);
      tracker.raise(createProblem({}));
      tracker.raise(createProblem({}));
      sender.sendAlert.mockClear();
      vi.setSystemTime(START_TIME + 42_000);
      tracker.clear("disk-space");

      expect(sender.sendAlert).not.toHaveBeenCalled();
      expect(tracker.getActiveProblemList()).toEqual([]);
      expect(tracker.getRecentEventList(10)[0]).toEqual({
        atMs: START_TIME + 42_000,
        kind: "resolved",
        key: "disk-space",
        title: "Low disk space",
        durationMs: 42_000,
      });
    });

    it("sends the recovery when any alert of the episode was sent, even if the first one was suppressed", () => {
      sender.sendAlert.mockReturnValueOnce(AlertDecisionEnum.Suppressed);
      tracker.raise(createProblem({}));
      tracker.raise(createProblem({}));
      sender.sendAlert.mockClear();
      tracker.clear("disk-space");

      expect(sender.sendAlert.mock.calls.map(([alert]) => alert.key)).toEqual(["resolved:disk-space"]);
    });

    it("announces the episode only when the alert is delivered", () => {
      sender.setDeliveryDeferred(true);
      tracker.raise(createProblem({}));
      sender.sendAlert.mockClear();
      tracker.clear("disk-space");

      expect(sender.sendAlert).not.toHaveBeenCalled();
      expect(tracker.getActiveProblemList()).toEqual([]);
    });

    it("sends the recovery right after the late delivery of the alert, in this order", () => {
      sender.setDeliveryDeferred(true);
      tracker.raise(createProblem({}));
      vi.setSystemTime(START_TIME + 42_000);
      tracker.clear("disk-space");

      expect(sender.sendAlert.mock.calls.map(([alert]) => alert.key)).toEqual(["disk-space"]);

      sender.deliverPending();

      expect(sender.sendAlert.mock.calls.map(([alert]) => alert.key)).toEqual(["disk-space", "resolved:disk-space"]);
      expect(sender.sendAlert.mock.calls[1]?.[0]).toEqual({
        key: "resolved:disk-space",
        text: `Resolved: Low disk space (since ${START_TEXT}, lasted 42 s)`,
        minRepeatIntervalMs: 0,
        isRoutine: true,
        occurredAtMs: START_TIME + 42_000,
      });

      sender.deliverPending();

      expect(sender.sendAlert).toHaveBeenCalledTimes(2);
    });

    it("cancels the waiting recovery when the problem is raised again and announces the new episode on delivery", () => {
      sender.setDeliveryDeferred(true);
      tracker.raise(createProblem({}));
      tracker.clear("disk-space");
      vi.setSystemTime(START_TIME + 10_000);
      tracker.raise(createProblem({}));
      sender.deliverPending();

      expect(sender.sendAlert.mock.calls.map(([alert]) => alert.key)).toEqual(["disk-space", "disk-space"]);

      vi.setSystemTime(START_TIME + 30_000);
      tracker.clear("disk-space");

      expect(sender.sendAlert.mock.calls.map(([alert]) => alert.key)).toEqual([
        "disk-space",
        "disk-space",
        "resolved:disk-space",
      ]);
      expect(sender.sendAlert.mock.calls[2]?.[0].text).toBe(
        `Resolved: Low disk space (since ${formatUtcTimestamp(START_TIME + 10_000)}, lasted 20 s)`,
      );
    });

    it("does not carry the announced mark over to the next episode", () => {
      tracker.raise(createProblem({}));
      tracker.clear("disk-space");
      sender.sendAlert.mockReturnValue(AlertDecisionEnum.Suppressed);
      tracker.raise(createProblem({}));
      sender.sendAlert.mockClear();
      tracker.clear("disk-space");

      expect(sender.sendAlert).not.toHaveBeenCalled();
    });
  });

  describe("reset of the repeat limit", () => {
    it("does not reset the alert keys when the episode lasted less than 30 minutes", () => {
      tracker.raise(createProblem({}));
      vi.setSystemTime(START_TIME + RESET_AFTER_EPISODE_MS - 1);
      tracker.clear("disk-space");

      expect(tracker.getActiveProblemList()).toEqual([]);
      expect(sender.resetKey).not.toHaveBeenCalled();
    });

    it("resets the alert keys when the episode lasted 30 minutes", () => {
      tracker.raise(createProblem({}));
      vi.setSystemTime(START_TIME + RESET_AFTER_EPISODE_MS);
      tracker.clear("disk-space");

      expect(sender.resetKey.mock.calls).toEqual([["disk-space"]]);
    });

    it("resets the alert keys of a long episode even when its alerts were suppressed", () => {
      sender.sendAlert.mockReturnValue(AlertDecisionEnum.Suppressed);
      tracker.raise(createProblem({}));
      vi.setSystemTime(START_TIME + 2 * RESET_AFTER_EPISODE_MS);
      tracker.clear("disk-space");

      expect(sender.resetKey.mock.calls).toEqual([["disk-space"]]);
    });
  });

  describe("duration text", () => {
    it.each([
      [42_000, "42 s"],
      [7 * MINUTE_MS + 20_000, "7 min"],
      [59_000, "59 s"],
      [60_000, "1 min"],
      [3599_000, "59 min"],
      [3600_000, "1 h"],
      [7200_000, "2 h"],
      [7500_000, "2 h 5 min"],
      [2 * HOUR_MS + 5 * MINUTE_MS, "2 h 5 min"],
    ])("writes %i ms as %s", (durationMs, expectedText) => {
      tracker.raise(createProblem({}));
      vi.setSystemTime(START_TIME + durationMs);
      tracker.clear("disk-space");

      expect(sender.sendAlert.mock.calls.at(-1)?.[0].text).toBe(
        `Resolved: Low disk space (since ${START_TEXT}, lasted ${expectedText})`,
      );
    });
  });

  describe("events", () => {
    it("lists the newest first and honours the limit", () => {
      tracker.raise(createProblem({}));
      vi.setSystemTime(START_TIME + 1000);
      tracker.clear("disk-space");
      vi.setSystemTime(START_TIME + 2000);
      tracker.raise(createProblem({}));

      expect(tracker.getRecentEventList(10).map((event) => [event.kind, event.atMs])).toEqual([
        ["raised", START_TIME + 2000],
        ["resolved", START_TIME + 1000],
        ["raised", START_TIME],
      ]);
      expect(tracker.getRecentEventList(2)).toHaveLength(2);
      expect(tracker.getRecentEventList(2)[0]?.atMs).toBe(START_TIME + 2000);
      expect(tracker.getRecentEventList(0)).toEqual([]);
    });

    it("keeps at most 50 events and drops the oldest", () => {
      for (let episode = 0; episode < 40; episode += 1) {
        vi.setSystemTime(START_TIME + episode * 1000);
        tracker.raise(createProblem({}));
        tracker.clear("disk-space");
      }

      const eventList = tracker.getRecentEventList(1000);

      expect(eventList).toHaveLength(50);
      expect(eventList[0]?.atMs).toBe(START_TIME + 39_000);
      expect(eventList.at(-1)?.atMs).toBe(START_TIME + 15_000);
      expect(eventList.at(-1)?.kind).toBe("raised");
    });
  });
});
