import type { Logger } from "pino";

import type { AddressChannel, OiSample, SweepResultEnum } from "../shared/oiParser.types.js";
import type { SymbolQueue } from "./symbolQueue.types.js";

interface OiSampleHandler {
  (sample: OiSample): void;
}

interface SweepSettings {
  addressIndex: number;
  addressCount: number;
  denseWindowStartMs: number;
  denseWindowEndMs: number;
  denseSweepSharePercent: number;
  endGuardMs: number;
  maxInFlightCount: number;
  onSweepResult(result: SweepResultEnum): void;
  onSweepDuration(durationMs: number): void;
  onSweepCarriedOver(count: number): void;
  onScheduleUnavailable(detail: string): void;
  onScheduleRestored(): void;
}

interface CreateAddressWorkerArgs {
  channel: AddressChannel;
  queue: SymbolQueue;
  weightBudgetPerAddress: number;
  onSample: OiSampleHandler;
  logger: Logger;
  sweep?: SweepSettings;
}

interface AddressWorker {
  start(): void;
  stop(): Promise<void>;
}

export type { AddressWorker, CreateAddressWorkerArgs, OiSampleHandler, SweepSettings };
