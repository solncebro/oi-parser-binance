import type { AddressPauseReasonEnum } from "../shared/oiParser.types.js";

interface StoredAddressPause {
  sourceAddress: string;
  reason: AddressPauseReasonEnum;
  pausedUntil: number;
}

interface CreateAddressPauseStoreArgs {
  databaseUrl: string;
}

interface AddressPauseStore {
  verifySchema(): Promise<void>;
  loadActivePauseList(now: number): Promise<StoredAddressPause[]>;
  savePause(pause: StoredAddressPause): Promise<void>;
  close(): Promise<void>;
}

interface AddressPauseRow {
  sourceAddress: string;
  reason: string;
  pausedUntil: string;
}

export type { AddressPauseRow, AddressPauseStore, CreateAddressPauseStoreArgs, StoredAddressPause };
