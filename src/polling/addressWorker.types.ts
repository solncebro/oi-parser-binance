import type { Logger } from "pino";

import type { AddressChannel, OiSample } from "../shared/oiParser.types.js";
import type { SymbolQueue } from "./symbolQueue.types.js";

interface OiSampleHandler {
  (sample: OiSample): void;
}

interface CreateAddressWorkerArgs {
  channel: AddressChannel;
  queue: SymbolQueue;
  weightBudgetPerAddress: number;
  onSample: OiSampleHandler;
  logger: Logger;
}

interface AddressWorker {
  start(): void;
  stop(): Promise<void>;
}

export type { AddressWorker, CreateAddressWorkerArgs };
