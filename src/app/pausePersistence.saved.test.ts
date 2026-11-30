import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AddressPauseStore, StoredAddressPause } from "../database/addressPauseStore.types.js";
import { AddressPauseReasonEnum, AlertDecisionEnum } from "../shared/oiParser.types.js";
import { createPausePersistence } from "./pausePersistence.js";
import type { PausePersistence } from "./pausePersistence.types.js";

const ADDRESS = "10.3.0.1";
const NOW = 1_800_000_000_000;
const RETRY_MS = 15_000;

describe("pause persistence saved notification", () => {
  let savePause: ReturnType<typeof vi.fn<(pause: StoredAddressPause) => Promise<void>>>;
  let savedAddressList: string[];

  function createPersistence(onSaved: (sourceAddress: string) => void): PausePersistence {
    const store: AddressPauseStore = {
      verifySchema: () => Promise.resolve(),
      loadActivePauseList: () => Promise.resolve([]),
      savePause,
      close: () => Promise.resolve(),
    };

    return createPausePersistence({
      store,
      savedPauseList: [],
      alertSender: { sendAlert: () => AlertDecisionEnum.Sent, resetKey: () => undefined },
      onSaveFailed: () => undefined,
      onSaved,
    });
  }

  function observe(persistence: PausePersistence): void {
    persistence.observeExchangePause({
      sourceAddress: ADDRESS,
      exchangePause: { reason: AddressPauseReasonEnum.Banned, pausedUntil: NOW + 120_000 },
      now: NOW,
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    savePause = vi.fn<(pause: StoredAddressPause) => Promise<void>>(() => Promise.resolve());
    savedAddressList = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports the address after a successful save", async () => {
    const persistence = createPersistence((sourceAddress) => {
      savedAddressList.push(sourceAddress);
    });

    observe(persistence);
    await vi.advanceTimersByTimeAsync(0);

    expect(savedAddressList).toEqual([ADDRESS]);

    await persistence.stop();
  });

  it("does not report a failed save and reports the address once the retry succeeds", async () => {
    savePause.mockRejectedValueOnce(new Error("down"));

    const persistence = createPersistence((sourceAddress) => {
      savedAddressList.push(sourceAddress);
    });

    observe(persistence);
    await vi.advanceTimersByTimeAsync(0);

    expect(savedAddressList).toEqual([]);

    await vi.advanceTimersByTimeAsync(RETRY_MS);

    expect(savedAddressList).toEqual([ADDRESS]);

    await persistence.stop();
  });

  it("keeps the pause saved when the handler throws", async () => {
    const persistence = createPersistence(() => {
      throw new Error("handler failed");
    });

    observe(persistence);
    await vi.advanceTimersByTimeAsync(0);
    observe(persistence);
    await persistence.stop();

    expect(savePause).toHaveBeenCalledTimes(1);
  });
});
