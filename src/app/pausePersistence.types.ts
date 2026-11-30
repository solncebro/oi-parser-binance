import type { AddressPauseStore, StoredAddressPause } from "../database/addressPauseStore.types.js";
import type { ExchangePause } from "../polling/addressLimiter.types.js";
import type { AlertSender } from "../shared/oiParser.types.js";

interface PauseSaveFailureHandler {
  (sourceAddress: string, error: unknown): void;
}

interface PauseSavedHandler {
  (sourceAddress: string): void;
}

interface CreatePausePersistenceArgs {
  store: AddressPauseStore;
  savedPauseList: StoredAddressPause[];
  alertSender: AlertSender;
  onSaveFailed: PauseSaveFailureHandler;
  onSaved?: PauseSavedHandler;
}

interface ObserveExchangePauseArgs {
  sourceAddress: string;
  exchangePause: ExchangePause | null;
  now: number;
}

interface PausePersistence {
  observeExchangePause(args: ObserveExchangePauseArgs): void;
  stop(): Promise<void>;
}

interface AddressPauseState {
  savedUntil: number;
  notifiedUntil: number;
  pendingPause: StoredAddressPause | null;
  activeSave: Promise<void> | null;
  retryTimer: NodeJS.Timeout | null;
}

export type {
  AddressPauseState,
  CreatePausePersistenceArgs,
  ObserveExchangePauseArgs,
  PausePersistence,
  PauseSavedHandler,
};
