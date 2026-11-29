import type { Mock } from "vitest";

import type { AddressPauseStore, StoredAddressPause } from "../database/addressPauseStore.types.js";

interface RecordingPauseStore {
  store: AddressPauseStore;
  savePause: Mock<(pause: StoredAddressPause) => Promise<void>>;
}

interface RecordedSaveFailure {
  sourceAddress: string;
  error: unknown;
}

export type { RecordedSaveFailure, RecordingPauseStore };
