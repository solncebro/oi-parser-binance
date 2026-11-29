import type { Logger } from "pino";

import type { HealthMonitor } from "../health/healthMonitor.types.js";
import type { SymbolQueue } from "../polling/symbolQueue.types.js";
import type { AddressChannel, MinuteKlineAggregator } from "../shared/oiParser.types.js";

interface CreateExchangeHousekeepingArgs {
  channelList: AddressChannel[];
  queue: SymbolQueue;
  aggregator: MinuteKlineAggregator;
  healthMonitor: HealthMonitor;
  logger: Logger;
  refreshIntervalMs: number;
}

interface ExchangeHousekeeping {
  start(): void;
  stop(): void;
  refreshSymbolList(): Promise<boolean>;
}

export type { CreateExchangeHousekeepingArgs, ExchangeHousekeeping };
