import type { AddressPauseStore, StoredAddressPause } from "../database/addressPauseStore.types.js";
import type { ClockDriftMeasurement, HealthMonitor } from "../health/healthMonitor.types.js";
import type {
  AddressChannel,
  BinancePublicClient,
  KlineWriter,
  MinuteKlineAggregator,
} from "../shared/oiParser.types.js";

interface CreateStubAddressChannelArgs {
  client: BinancePublicClient;
}

interface StubAddressChannel extends AddressChannel {
  isOpen: boolean;
  failure: Error | null;
  sendCount: number;
}

interface StubHealthMonitor extends HealthMonitor {
  readonly clockDriftList: ClockDriftMeasurement[];
}

interface StubAggregator extends MinuteKlineAggregator {
  readonly forgottenSymbolList: string[];
}

interface Gate {
  promise: Promise<void>;
  open(): void;
}

interface FakeKlineWriter extends KlineWriter {
  verifyGate: Promise<void> | null;
  verifyFailure: Error | null;
  verifyCallCount: number;
  closeCallCount: number;
}

interface FakeAddressPauseStore extends AddressPauseStore {
  verifyGate: Promise<void> | null;
  loadGate: Promise<void> | null;
  loadFailure: Error | null;
  storedPauseList: StoredAddressPause[];
  savePauseFailure: Error | null;
  readonly savedPauseList: StoredAddressPause[];
  readonly loadNowList: number[];
  closeCallCount: number;
  verifyCallCount: number;
}

export type {
  FakeAddressPauseStore,
  FakeKlineWriter,
  Gate,
  CreateStubAddressChannelArgs,
  StubAddressChannel,
  StubAggregator,
  StubHealthMonitor,
};
