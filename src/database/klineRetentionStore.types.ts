interface CreateKlineRetentionStoreArgs {
  databaseUrl: string;
}

interface DeleteRowsBeforeArgs {
  symbol: string;
  beforeTimeMs: number;
}

interface KlineRetentionStore {
  readSymbolList(): Promise<string[]>;
  deleteRowsBefore(args: DeleteRowsBeforeArgs): Promise<number>;
  close(): Promise<void>;
}

interface StoredSymbolRowRaw {
  symbol: string;
}

export type { CreateKlineRetentionStoreArgs, DeleteRowsBeforeArgs, KlineRetentionStore, StoredSymbolRowRaw };
