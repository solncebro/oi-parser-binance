import type { StoredAddressPause } from "../database/addressPauseStore.types.js";
import { formatUtcTimestamp } from "../shared/time.js";
import type {
  AddressPauseState,
  CreatePausePersistenceArgs,
  ObserveExchangePauseArgs,
  PausePersistence,
} from "./pausePersistence.types.js";

const UNKNOWN_BAN_PERSIST_MS = 259_200_000;
const PAUSE_SAVE_RETRY_MS = 15_000;
const PAUSE_EXTENSION_ALERT_MIN_MS = 60_000;

function createAddressPauseState(savedUntil: number): AddressPauseState {
  return { savedUntil, notifiedUntil: savedUntil, pendingPause: null, activeSave: null, retryTimer: null };
}

function createPausePersistence(args: CreatePausePersistenceArgs): PausePersistence {
  const { store, alertSender, onSaveFailed, onSaved } = args;
  const stateBySourceAddress = new Map<string, AddressPauseState>();
  let isStopping = false;
  let isStopped = false;

  for (const savedPause of args.savedPauseList) {
    stateBySourceAddress.set(savedPause.sourceAddress, createAddressPauseState(savedPause.pausedUntil));
  }

  function getState(sourceAddress: string): AddressPauseState {
    const existingState = stateBySourceAddress.get(sourceAddress);

    if (existingState !== undefined) {
      return existingState;
    }

    const createdState = createAddressPauseState(0);

    stateBySourceAddress.set(sourceAddress, createdState);

    return createdState;
  }

  function notifySaveFailed(sourceAddress: string, error: unknown): void {
    try {
      onSaveFailed(sourceAddress, error);
    } catch {
      return;
    }
  }

  function notifySaved(sourceAddress: string): void {
    try {
      onSaved?.(sourceAddress);
    } catch {
      return;
    }
  }

  function scheduleRetry(state: AddressPauseState): void {
    if (isStopping || state.retryTimer !== null) {
      return;
    }

    state.retryTimer = setTimeout(() => {
      state.retryTimer = null;
      startSave(state);
    }, PAUSE_SAVE_RETRY_MS);
  }

  async function savePendingPause(state: AddressPauseState): Promise<void> {
    while (state.pendingPause !== null) {
      const pause: StoredAddressPause = state.pendingPause;

      try {
        await store.savePause(pause);
      } catch (error) {
        notifySaveFailed(pause.sourceAddress, error);
        scheduleRetry(state);

        return;
      }

      state.savedUntil = Math.max(state.savedUntil, pause.pausedUntil);
      notifySaved(pause.sourceAddress);

      if (state.pendingPause === pause) {
        state.pendingPause = null;
      }
    }
  }

  function startSave(state: AddressPauseState): void {
    if (state.activeSave !== null || state.retryTimer !== null) {
      return;
    }

    const savePromise: Promise<void> = savePendingPause(state).finally(() => {
      state.activeSave = null;
    });

    state.activeSave = savePromise;
  }

  function observeExchangePause(observeArgs: ObserveExchangePauseArgs): void {
    const { sourceAddress, exchangePause, now } = observeArgs;

    if (isStopped || exchangePause === null) {
      return;
    }

    const pausedUntil = exchangePause.pausedUntil ?? now + UNKNOWN_BAN_PERSIST_MS;
    const state = getState(sourceAddress);
    const knownUntil = Math.max(state.savedUntil, state.pendingPause?.pausedUntil ?? 0);

    if (pausedUntil <= knownUntil) {
      return;
    }

    if (state.notifiedUntil <= now) {
      state.notifiedUntil = pausedUntil;
    } else if (pausedUntil - state.notifiedUntil > PAUSE_EXTENSION_ALERT_MIN_MS) {
      state.notifiedUntil = pausedUntil;
      alertSender.sendAlert({
        key: `address:${sourceAddress}:pause-extended`,
        text: `Address ${sourceAddress} exchange pause extended until ${formatUtcTimestamp(pausedUntil)}`,
        minRepeatIntervalMs: 0,
      });
    }

    state.pendingPause = { sourceAddress, reason: exchangePause.reason, pausedUntil };
    startSave(state);
  }

  async function finishState(state: AddressPauseState): Promise<void> {
    if (state.retryTimer !== null) {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
    }

    if (state.activeSave !== null) {
      await state.activeSave;
    }

    startSave(state);

    while (state.activeSave !== null) {
      await state.activeSave;
    }
  }

  function hasActiveSave(): boolean {
    return [...stateBySourceAddress.values()].some((state) => state.activeSave !== null);
  }

  async function stop(): Promise<void> {
    isStopping = true;

    do {
      await Promise.all([...stateBySourceAddress.values()].map(finishState));
    } while (hasActiveSave());

    isStopped = true;
  }

  return { observeExchangePause, stop };
}

export { createPausePersistence };
