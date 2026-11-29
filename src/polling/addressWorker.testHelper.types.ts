import type { AddressLimiter } from "./addressLimiter.types.js";
import type { AddressWorker } from "./addressWorker.types.js";
import type { FakeBinanceClient, RecordedChannelEvents } from "./fakeBinanceClient.testHelper.types.js";
import type { SymbolQueue } from "./symbolQueue.types.js";
import type { OiSample } from "../shared/oiParser.types.js";

interface WorkerFixture {
  client: FakeBinanceClient;
  queue: SymbolQueue;
  worker: AddressWorker;
  sampleList: OiSample[];
  logLineList: Record<string, unknown>[];
}

interface CreateWorkerFixtureArgs {
  weightBudgetPerAddress: number;
  maxInFlightCount?: number;
  onSampleError?: Error;
}

interface FailureSeriesFixture {
  limiter: AddressLimiter;
  worker: AddressWorker;
  events: RecordedChannelEvents;
  requestCountBySymbol: Map<string, number>;
}

export type { CreateWorkerFixtureArgs, FailureSeriesFixture, WorkerFixture };
