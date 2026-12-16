import type { Logger } from "pino";

import type { KlineRetentionStore } from "./klineRetentionStore.types.js";

interface CreateKlineRetentionCleanerArgs {
  store: KlineRetentionStore;
  logger: Logger;
  firstPassDelayMs?: number;
  passIntervalMs?: number;
  symbolPauseMs?: number;
}

interface KlineRetentionCleaner {
  start(): void;
  stop(): void;
}

export type { CreateKlineRetentionCleanerArgs, KlineRetentionCleaner };
