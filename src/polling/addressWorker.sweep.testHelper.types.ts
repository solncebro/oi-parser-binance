import type { AddressWorker, OiSampleHandler } from "./addressWorker.types.js";
import type { FakeBinanceClient, RecordedChannelEvents } from "./fakeBinanceClient.testHelper.types.js";
import type { SymbolQueue } from "./symbolQueue.types.js";
import type { SweepResultEnum } from "../shared/oiParser.types.js";

interface CreateSweepFixtureArgs {
  addressCount: number;
  symbolCount: number;
  weightBudgetPerAddress: number;
  maxInFlightCount?: number;
  onSample?: OiSampleHandler;
}

interface RestoredCounter {
  value: number;
}

interface SweepFixture {
  clientList: FakeBinanceClient[];
  workerList: AddressWorker[];
  eventsList: RecordedChannelEvents[];
  queue: SymbolQueue;
  resultListByAddress: SweepResultEnum[][];
  durationListByAddress: number[][];
  carriedOverListByAddress: number[][];
  unavailableDetailList: string[];
  restoredCount: RestoredCounter;
  logLineList: Record<string, unknown>[];
}

export type { CreateSweepFixtureArgs, RestoredCounter, SweepFixture };
