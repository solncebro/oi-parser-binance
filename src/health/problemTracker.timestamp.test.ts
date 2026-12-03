import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatUtcTimestamp } from "../shared/time.js";
import { createProblemTracker } from "./problemTracker.js";
import { createRecordingAlertSender } from "./problemTracker.testHelper.js";
import type { RecordingAlertSender } from "./problemTracker.testHelper.types.js";
import type { Problem, ProblemTracker } from "./problemTracker.types.js";

const T1 = 1_795_850_000_000;
const T2 = T1 + 42_000;
const T3 = T1 + 100_000;
const HOUR_MS = 3_600_000;
const ALERT_TEXT = "Disk free space is 10.0% (limit 20%)";

function createProblem(): Problem {
  return {
    key: "disk-space",
    title: "Low disk space",
    text: ALERT_TEXT,
    confirmMs: 0,
    alert: { key: "disk-space", text: ALERT_TEXT, minRepeatIntervalMs: HOUR_MS },
  };
}

describe("problem tracker timestamps", () => {
  let sender: RecordingAlertSender;
  let tracker: ProblemTracker;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T1);
    sender = createRecordingAlertSender();
    tracker = createProblemTracker({ alertSender: sender });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the recovery with the start of the problem, the duration and the closing moment as the event time", () => {
    tracker.raise(createProblem());
    sender.sendAlert.mockClear();
    vi.setSystemTime(T2);
    tracker.clear("disk-space");

    expect(sender.sendAlert.mock.calls).toEqual([
      [
        {
          key: "resolved:disk-space",
          text: `Resolved: Low disk space (since ${formatUtcTimestamp(T1)}, lasted 42 s)`,
          minRepeatIntervalMs: 0,
          isRoutine: true,
          occurredAtMs: T2,
        },
      ],
    ]);
  });

  it("sends the recovery of a problem closed before the delivery with the closing moment, not the delivery moment", () => {
    sender.setDeliveryDeferred(true);
    tracker.raise(createProblem());
    vi.setSystemTime(T2);
    tracker.clear("disk-space");

    expect(sender.sendAlert.mock.calls.map(([alert]) => alert.key)).toEqual(["disk-space"]);

    vi.setSystemTime(T3);
    sender.deliverPending();

    expect(sender.sendAlert.mock.calls.map(([alert]) => alert.key)).toEqual(["disk-space", "resolved:disk-space"]);
    expect(sender.sendAlert.mock.calls[1]?.[0].occurredAtMs).toBe(T2);
    expect(sender.sendAlert.mock.calls[1]?.[0].text).toBe(
      `Resolved: Low disk space (since ${formatUtcTimestamp(T1)}, lasted 42 s)`,
    );
  });

  it("leaves the first alert of the episode as it is and marks the repeated raise with the start of the problem", () => {
    tracker.raise(createProblem());
    vi.setSystemTime(T2);
    tracker.raise(createProblem());

    expect(sender.sendAlert.mock.calls.map(([alert]) => alert.text)).toEqual([
      ALERT_TEXT,
      `${ALERT_TEXT} (ongoing since ${formatUtcTimestamp(T1)})`,
    ]);
    expect(tracker.getActiveProblemList()[0]?.text).toBe(ALERT_TEXT);
  });

  it("leaves the first alert of a new episode without the mark after the problem was closed and raised again", () => {
    tracker.raise(createProblem());
    vi.setSystemTime(T2);
    tracker.clear("disk-space");
    vi.setSystemTime(T3);
    tracker.raise(createProblem());

    const alertList = sender.sendAlert.mock.calls.map(([alert]) => alert);

    expect(alertList.map((alert) => alert.key)).toEqual(["disk-space", "resolved:disk-space", "disk-space"]);
    expect(alertList[0]?.text).toBe(ALERT_TEXT);
    expect(alertList[2]?.text).toBe(ALERT_TEXT);
  });
});
