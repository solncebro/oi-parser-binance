import type { Mock } from "vitest";

import type { DeleteRowsBeforeArgs, KlineRetentionStore } from "../database/klineRetentionStore.types.js";

interface FakeRetentionStoreState {
  store: KlineRetentionStore;
  readSymbolList: Mock<() => Promise<string[]>>;
  deleteRowsBefore: Mock<(args: DeleteRowsBeforeArgs) => Promise<number>>;
  close: Mock<() => Promise<void>>;
  createdUrlList: string[];
}

export type { FakeRetentionStoreState };
