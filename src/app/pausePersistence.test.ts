import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AddressPauseStore, StoredAddressPause } from "../database/addressPauseStore.types.js";
import { AddressPauseReasonEnum, AlertDecisionEnum } from "../shared/oiParser.types.js";
import type { Alert } from "../shared/oiParser.types.js";
import { formatUtcTimestamp } from "../shared/time.js";
import { createPausePersistence } from "./pausePersistence.js";
import type { RecordedSaveFailure, RecordingPauseStore } from "./pausePersistence.testHelper.types.js";
import type { PausePersistence } from "./pausePersistence.types.js";
import { createGate } from "./stubParts.testHelper.js";

const ADDRESS_A = "10.3.0.1";
const ADDRESS_B = "10.3.0.2";
const NOW = 1_800_000_000_000;
const RETRY_MS = 15_000;
const UNKNOWN_BAN_PERSIST_MS = 259_200_000;

function createStore(): RecordingPauseStore {
  const savePause = vi.fn<(pause: StoredAddressPause) => Promise<void>>(() => Promise.resolve());
  const store: AddressPauseStore = {
    verifySchema: () => Promise.resolve(),
    loadActivePauseList: () => Promise.resolve([]),
    savePause,
    close: () => Promise.resolve(),
  };

  return { store, savePause };
}

function observeAt(persistence: PausePersistence, now: number, pausedUntil: number): void {
  persistence.observeExchangePause({
    sourceAddress: ADDRESS_A,
    exchangePause: { reason: AddressPauseReasonEnum.Banned, pausedUntil },
    now,
  });
}

function observe(persistence: PausePersistence, sourceAddress: string, pausedUntil: number | null): void {
  persistence.observeExchangePause({
    sourceAddress,
    exchangePause: { reason: AddressPauseReasonEnum.Banned, pausedUntil },
    now: NOW,
  });
}

async function flushPromises(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe("pause persistence", () => {
  let storeParts: RecordingPauseStore;
  let failureList: RecordedSaveFailure[];
  let alertList: Alert[];

  function createPersistence(savedPauseList: StoredAddressPause[] = []): PausePersistence {
    return createPausePersistence({
      store: storeParts.store,
      savedPauseList,
      alertSender: {
        sendAlert: (alert) => {
          alertList.push(alert);

          return AlertDecisionEnum.Sent;
        },
        resetKey: () => undefined,
      },
      onSaveFailed: (sourceAddress, error) => {
        failureList.push({ sourceAddress, error });
      },
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    storeParts = createStore();
    failureList = [];
    alertList = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves a pause with its term and reason, and nothing for a term that is not longer", async () => {
    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();
    observe(persistence, ADDRESS_A, NOW + 120_000);
    observe(persistence, ADDRESS_A, NOW + 60_000);
    await flushPromises();

    expect(storeParts.savePause.mock.calls).toEqual([
      [{ sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 120_000 }],
    ]);

    await persistence.stop();
  });

  it("saves a longer term that comes after a shorter one", async () => {
    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();
    observe(persistence, ADDRESS_A, NOW + 600_000);
    await flushPromises();

    expect(storeParts.savePause.mock.calls.map(([pause]) => pause.pausedUntil)).toEqual([NOW + 120_000, NOW + 600_000]);

    await persistence.stop();
  });

  it("saves a term of a longer pause even when the reason changes", async () => {
    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 10_000);
    await flushPromises();
    persistence.observeExchangePause({
      sourceAddress: ADDRESS_A,
      exchangePause: { reason: AddressPauseReasonEnum.RateLimited, pausedUntil: NOW + 20_000 },
      now: NOW,
    });
    await flushPromises();

    expect(storeParts.savePause.mock.calls.map(([pause]) => pause.reason)).toEqual([
      AddressPauseReasonEnum.Banned,
      AddressPauseReasonEnum.RateLimited,
    ]);

    await persistence.stop();
  });

  it("does not save a term that is not longer than the saved one read at the start", async () => {
    const persistence = createPersistence([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 500_000 },
    ]);

    observe(persistence, ADDRESS_A, NOW + 500_000);
    observe(persistence, ADDRESS_A, NOW + 400_000);
    await flushPromises();

    expect(storeParts.savePause).not.toHaveBeenCalled();

    observe(persistence, ADDRESS_A, NOW + 500_001);
    await flushPromises();

    expect(storeParts.savePause).toHaveBeenCalledTimes(1);

    await persistence.stop();
  });

  it("saves a ban without a term for three days counted from now", async () => {
    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, null);
    await flushPromises();

    expect(storeParts.savePause.mock.calls).toEqual([
      [{ sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + UNKNOWN_BAN_PERSIST_MS }],
    ]);

    await persistence.stop();
  });

  it("ignores a missing pause", async () => {
    const persistence = createPersistence();

    persistence.observeExchangePause({ sourceAddress: ADDRESS_A, exchangePause: null, now: NOW });
    await flushPromises();

    expect(storeParts.savePause).not.toHaveBeenCalled();

    await persistence.stop();
  });

  it("never runs two saves for one address at once and saves only the largest term that grew meanwhile", async () => {
    const gate = createGate();
    let activeSaveCount = 0;
    let maxActiveSaveCount = 0;

    storeParts.savePause.mockImplementation(async () => {
      activeSaveCount += 1;
      maxActiveSaveCount = Math.max(maxActiveSaveCount, activeSaveCount);
      await gate.promise;
      activeSaveCount -= 1;
    });

    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    observe(persistence, ADDRESS_A, NOW + 300_000);
    observe(persistence, ADDRESS_A, NOW + 600_000);
    await flushPromises();

    expect(storeParts.savePause).toHaveBeenCalledTimes(1);

    gate.open();
    await flushPromises();

    expect(storeParts.savePause.mock.calls.map(([pause]) => pause.pausedUntil)).toEqual([NOW + 120_000, NOW + 600_000]);
    expect(maxActiveSaveCount).toBe(1);

    await persistence.stop();
  });

  it("keeps saves of different addresses independent", async () => {
    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    observe(persistence, ADDRESS_B, NOW + 60_000);
    await flushPromises();

    expect(storeParts.savePause.mock.calls.map(([pause]) => pause.sourceAddress).sort()).toEqual([
      ADDRESS_A,
      ADDRESS_B,
    ]);

    await persistence.stop();
  });

  it("reports a failed save, keeps the term pending and saves it on the retry after 15 seconds", async () => {
    storeParts.savePause.mockRejectedValueOnce(new Error("connection lost"));

    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();

    expect(failureList).toHaveLength(1);
    expect(failureList[0]?.sourceAddress).toBe(ADDRESS_A);
    expect((failureList[0]?.error as Error).message).toBe("connection lost");
    expect(storeParts.savePause).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(RETRY_MS - 1);

    expect(storeParts.savePause).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);

    expect(storeParts.savePause).toHaveBeenCalledTimes(2);
    expect(storeParts.savePause.mock.calls[1]?.[0].pausedUntil).toBe(NOW + 120_000);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

    expect(storeParts.savePause).toHaveBeenCalledTimes(2);

    await persistence.stop();
  });

  it("retries every 15 seconds until the save succeeds", async () => {
    storeParts.savePause.mockRejectedValueOnce(new Error("down 1")).mockRejectedValueOnce(new Error("down 2"));

    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(RETRY_MS);

    expect(storeParts.savePause).toHaveBeenCalledTimes(2);
    expect(failureList).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(RETRY_MS);

    expect(storeParts.savePause).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);

    await persistence.stop();
  });

  it("saves the largest term when it grew during the wait for the retry, without an earlier extra save", async () => {
    storeParts.savePause.mockRejectedValueOnce(new Error("down"));

    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();
    observe(persistence, ADDRESS_A, NOW + 300_000);
    observe(persistence, ADDRESS_A, NOW + 600_000);
    observe(persistence, ADDRESS_A, NOW + 200_000);
    await flushPromises();

    expect(storeParts.savePause).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(RETRY_MS);

    expect(storeParts.savePause).toHaveBeenCalledTimes(2);
    expect(storeParts.savePause.mock.calls[1]?.[0].pausedUntil).toBe(NOW + 600_000);

    await persistence.stop();
  });

  it("does not let a failing handler of the failure break the saving", async () => {
    storeParts.savePause.mockRejectedValueOnce(new Error("down"));

    const persistence = createPausePersistence({
      store: storeParts.store,
      savedPauseList: [],
      alertSender: { sendAlert: () => AlertDecisionEnum.Sent, resetKey: () => undefined },
      onSaveFailed: () => {
        throw new Error("handler failed");
      },
    });

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(RETRY_MS);

    expect(storeParts.savePause).toHaveBeenCalledTimes(2);

    await persistence.stop();
  });

  it("on stop removes the retry timer and makes one more attempt to save what is pending", async () => {
    storeParts.savePause.mockRejectedValueOnce(new Error("down"));

    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();

    expect(vi.getTimerCount()).toBe(1);

    await persistence.stop();

    expect(vi.getTimerCount()).toBe(0);
    expect(storeParts.savePause).toHaveBeenCalledTimes(2);
    expect(storeParts.savePause.mock.calls[1]?.[0].pausedUntil).toBe(NOW + 120_000);
  });

  it("on stop makes one attempt and leaves no timer when that attempt fails too", async () => {
    storeParts.savePause.mockRejectedValue(new Error("down"));

    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();
    await persistence.stop();

    expect(storeParts.savePause).toHaveBeenCalledTimes(2);
    expect(failureList).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(RETRY_MS * 4);

    expect(storeParts.savePause).toHaveBeenCalledTimes(2);
  });

  it("on stop waits for a save in flight and then writes the term that grew meanwhile", async () => {
    const gate = createGate();

    storeParts.savePause.mockImplementationOnce(() => gate.promise);

    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    observe(persistence, ADDRESS_A, NOW + 600_000);
    await flushPromises();

    const stopPromise = persistence.stop();

    await flushPromises();

    expect(storeParts.savePause).toHaveBeenCalledTimes(1);

    gate.open();
    await stopPromise;

    expect(storeParts.savePause.mock.calls.map(([pause]) => pause.pausedUntil)).toEqual([NOW + 120_000, NOW + 600_000]);
  });

  it("saves nothing that is observed after the stop", async () => {
    const persistence = createPersistence();

    await persistence.stop();
    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();

    expect(storeParts.savePause).not.toHaveBeenCalled();
  });

  it("still saves a pause that arrives while the stop is writing what was pending", async () => {
    const gate = createGate();

    storeParts.savePause.mockImplementationOnce(() => gate.promise);

    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();

    const stopPromise = persistence.stop();

    await flushPromises();
    observe(persistence, ADDRESS_B, NOW + 600_000);
    gate.open();
    await stopPromise;

    expect(storeParts.savePause.mock.calls.map(([pause]) => [pause.sourceAddress, pause.pausedUntil])).toEqual([
      [ADDRESS_A, NOW + 120_000],
      [ADDRESS_B, NOW + 600_000],
    ]);
  });

  it("raises one alert about the extension when a ban with a longer term follows the first one", async () => {
    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();

    expect(alertList).toEqual([]);

    observe(persistence, ADDRESS_A, NOW + 600_000);
    await flushPromises();

    expect(alertList).toEqual([
      {
        key: `address:${ADDRESS_A}:pause-extended`,
        text: `Address ${ADDRESS_A} exchange pause extended until ${formatUtcTimestamp(NOW + 600_000)}`,
        minRepeatIntervalMs: 0,
      },
    ]);

    await persistence.stop();
  });

  it("raises no alert about the extension for the first pause or for a shorter or equal later term", async () => {
    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 600_000);
    observe(persistence, ADDRESS_A, NOW + 120_000);
    observe(persistence, ADDRESS_A, NOW + 600_000);
    await flushPromises();

    expect(alertList).toEqual([]);

    await persistence.stop();
  });

  it("counts a term still waiting for its save as the known one when it checks the extension", async () => {
    const gate = createGate();

    storeParts.savePause.mockImplementationOnce(() => gate.promise);

    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    observe(persistence, ADDRESS_A, NOW + 300_000);
    observe(persistence, ADDRESS_A, NOW + 200_000);
    gate.open();
    await flushPromises();

    expect(alertList.map((alert) => alert.key)).toEqual([`address:${ADDRESS_A}:pause-extended`]);

    await persistence.stop();
  });

  it("raises the alert about the extension when the known term was restored at the start", async () => {
    const persistence = createPersistence([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 120_000 },
    ]);

    observe(persistence, ADDRESS_A, NOW + 60_000);
    await flushPromises();

    expect(alertList).toEqual([]);

    observe(persistence, ADDRESS_A, NOW + 600_000);
    await flushPromises();

    expect(alertList.map((alert) => alert.key)).toEqual([`address:${ADDRESS_A}:pause-extended`]);

    await persistence.stop();
  });

  it("raises no alert about the extension for three bans without a term that come 200 ms apart, and saves the largest border", async () => {
    const persistence = createPersistence();

    for (const now of [NOW, NOW + 200, NOW + 400]) {
      persistence.observeExchangePause({
        sourceAddress: ADDRESS_A,
        exchangePause: { reason: AddressPauseReasonEnum.Banned, pausedUntil: null },
        now,
      });
      await flushPromises();
    }

    expect(alertList).toEqual([]);
    expect(storeParts.savePause.mock.calls.map(([pause]) => pause.pausedUntil)).toEqual([
      NOW + UNKNOWN_BAN_PERSIST_MS,
      NOW + 200 + UNKNOWN_BAN_PERSIST_MS,
      NOW + 400 + UNKNOWN_BAN_PERSIST_MS,
    ]);

    await persistence.stop();
  });

  it("raises the alert about the extension for a growth of 61 seconds and not for a growth of 59 seconds", async () => {
    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);
    observe(persistence, ADDRESS_A, NOW + 120_000 + 59_000);
    await flushPromises();

    expect(alertList).toEqual([]);

    observe(persistence, ADDRESS_B, NOW + 120_000);
    observe(persistence, ADDRESS_B, NOW + 120_000 + 61_000);
    await flushPromises();

    expect(alertList.map((alert) => alert.key)).toEqual([`address:${ADDRESS_B}:pause-extended`]);

    await persistence.stop();
  });

  it("measures the growth against the last border the owner was told about, so ten small steps give exactly one alert", async () => {
    const persistence = createPersistence();

    observe(persistence, ADDRESS_A, NOW + 120_000);

    for (let step = 1; step <= 10; step += 1) {
      observe(persistence, ADDRESS_A, NOW + 120_000 + step * 10_000);
      await flushPromises();
    }

    expect(alertList.map((alert) => alert.key)).toEqual([`address:${ADDRESS_A}:pause-extended`]);
    expect(storeParts.savePause.mock.calls.at(-1)?.[0].pausedUntil).toBe(NOW + 220_000);

    await persistence.stop();
  });

  it("treats a ban an hour after the previous one as a new pause: no extension alert, and one alert for a real extension right after it", async () => {
    const persistence = createPersistence();
    const anHourLater = NOW + 3_600_000;

    observe(persistence, ADDRESS_A, NOW + 120_000);
    await flushPromises();
    observeAt(persistence, anHourLater, anHourLater + 600_000);
    await flushPromises();

    expect(alertList).toEqual([]);

    observeAt(persistence, anHourLater, anHourLater + 1_200_000);
    await flushPromises();

    expect(alertList).toEqual([
      {
        key: `address:${ADDRESS_A}:pause-extended`,
        text: `Address ${ADDRESS_A} exchange pause extended until ${formatUtcTimestamp(anHourLater + 1_200_000)}`,
        minRepeatIntervalMs: 0,
      },
    ]);
    expect(storeParts.savePause.mock.calls.map(([pause]) => pause.pausedUntil)).toEqual([
      NOW + 120_000,
      anHourLater + 600_000,
      anHourLater + 1_200_000,
    ]);

    await persistence.stop();
  });

  it("treats a ban as a new pause when the border restored at the start has already passed", async () => {
    const persistence = createPersistence([
      { sourceAddress: ADDRESS_A, reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW - 1000 },
    ]);

    observe(persistence, ADDRESS_A, NOW + 600_000);
    await flushPromises();

    expect(alertList).toEqual([]);
    expect(storeParts.savePause.mock.calls.map(([pause]) => pause.pausedUntil)).toEqual([NOW + 600_000]);

    await persistence.stop();
  });
});
