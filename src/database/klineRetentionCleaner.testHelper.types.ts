import type { Mock } from "vitest";

import type { DeleteRowsBeforeArgs, KlineRetentionStore } from "./klineRetentionStore.types.js";

interface FakeRetentionStoreState {
  store: KlineRetentionStore;
  symbolList: string[];
  readSymbolList: Mock<() => Promise<string[]>>;
  deleteRowsBefore: Mock<(args: DeleteRowsBeforeArgs) => Promise<number>>;
  failureBySymbol: Map<string, Error>;
  deletedRowCountPerCall: number;
}

export type { FakeRetentionStoreState };
