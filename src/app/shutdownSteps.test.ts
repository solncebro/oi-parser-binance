import { describe, expect, it } from "vitest";

import { runShutdownStepList } from "./shutdownSteps.js";

describe("runShutdownStepList", () => {
  it("runs the steps one after another in the given order, waiting for each", async () => {
    const eventList: string[] = [];

    await runShutdownStepList(
      [
        {
          label: "slow",
          run: async () => {
            eventList.push("slow started");
            await new Promise<void>((resolve) => setTimeout(resolve, 20));
            eventList.push("slow finished");
          },
        },
        {
          label: "fast",
          run: () => {
            eventList.push("fast");
          },
        },
      ],
      () => {
        eventList.push("failure");
      },
    );

    expect(eventList).toEqual(["slow started", "slow finished", "fast"]);
  });

  it("reports a failed step and still runs the remaining steps", async () => {
    const eventList: string[] = [];
    const failedLabelList: string[] = [];
    const failedErrorList: unknown[] = [];
    const syncError = new Error("sync failure");
    const asyncError = new Error("async failure");

    await runShutdownStepList(
      [
        {
          label: "first",
          run: () => {
            throw syncError;
          },
        },
        {
          label: "second",
          run: () => {
            eventList.push("second");
          },
        },
        { label: "third", run: () => Promise.reject(asyncError) },
        {
          label: "fourth",
          run: () => {
            eventList.push("fourth");
          },
        },
      ],
      (label, error) => {
        failedLabelList.push(label);
        failedErrorList.push(error);
      },
    );

    expect(eventList).toEqual(["second", "fourth"]);
    expect(failedLabelList).toEqual(["first", "third"]);
    expect(failedErrorList).toEqual([syncError, asyncError]);
  });

  it("does nothing for an empty list", async () => {
    await expect(runShutdownStepList([], () => undefined)).resolves.toBeUndefined();
  });
});
