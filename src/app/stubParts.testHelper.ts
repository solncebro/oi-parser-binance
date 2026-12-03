import type { StoredAddressPause } from "../database/addressPauseStore.types.js";
import type { ClockDriftMeasurement } from "../health/healthMonitor.types.js";
import type { ExchangeRequest, ExchangeResponse, KlineWriteResult } from "../shared/oiParser.types.js";
import type {
  CreateStubAddressChannelArgs,
  FakeAddressPauseStore,
  FakeKlineWriter,
  Gate,
  StubAddressChannel,
  StubAggregator,
  StubHealthMonitor,
} from "./stubParts.testHelper.types.js";

function createStubAddressChannel(args: CreateStubAddressChannelArgs): StubAddressChannel {
  const { client } = args;

  async function send<Value>(request: ExchangeRequest<Value>): Promise<ExchangeResponse<Value> | null> {
    channel.sendCount += 1;

    if (channel.failure !== null) {
      throw channel.failure;
    }

    if (!channel.isOpen) {
      return null;
    }

    return request(client);
  }

  const channel: StubAddressChannel = {
    sourceAddress: client.sourceAddress,
    isOpen: true,
    failure: null,
    sendCount: 0,
    isSendAllowed: () => channel.isOpen,
    getPausedUntil: () => null,
    send,
  };

  return channel;
}

function createStubHealthMonitor(): StubHealthMonitor {
  const clockDriftList: ClockDriftMeasurement[] = [];

  return {
    clockDriftList,
    start: () => undefined,
    stop: () => undefined,
    handleRequestFinished: () => undefined,
    handleSampleOutcome: () => undefined,
    handleWriteSucceeded: () => undefined,
    handleWriteFailed: () => undefined,
    handleSweepResult: () => undefined,
    handleSweepCarriedOver: () => undefined,
    handleSweepDuration: () => undefined,
    handleSweepScheduleUnavailable: () => undefined,
    handleSweepScheduleRestored: () => undefined,
    handleAddressStateChanged: () => undefined,
    handleClockDrift: (measurement) => {
      clockDriftList.push(measurement);
    },
    handleBufferOverflow: () => undefined,
    handleDatabaseNotReady: () => undefined,
    handleDatabaseReady: () => undefined,
    handlePauseSaveFailed: () => undefined,
    handlePauseSaved: () => undefined,
    handleDataLag: () => undefined,
    handleDataLagCheckFailed: () => undefined,
    handleDataLagCheckSucceeded: () => undefined,
    handleFatalError: () => undefined,
    announceStarted: () => undefined,
    getActiveProblemList: () => [],
    getRecentEventList: () => [],
  };
}

function createStubAggregator(): StubAggregator {
  const forgottenSymbolList: string[] = [];

  return {
    forgottenSymbolList,
    applySample: () => {
      throw new Error("The stub aggregator does not accept samples");
    },
    forgetSymbol: (symbol) => {
      forgottenSymbolList.push(symbol);
    },
  };
}

function createGate(): Gate {
  let openGate: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    openGate = resolve;
  });

  return { promise, open: openGate };
}

function createFakeKlineWriter(): FakeKlineWriter {
  const writer: FakeKlineWriter = {
    verifyGate: null,
    verifyFailure: null,
    verifyCallCount: 0,
    closeCallCount: 0,
    verifySchema: async () => {
      writer.verifyCallCount += 1;

      if (writer.verifyGate !== null) {
        await writer.verifyGate;
      }

      if (writer.verifyFailure !== null) {
        throw writer.verifyFailure;
      }
    },
    writeChangeList: (): Promise<KlineWriteResult> =>
      Promise.resolve({ upsertRowCount: 0, updateOnlyRowCount: 0, durationMs: 0 }),
    close: () => {
      writer.closeCallCount += 1;

      return Promise.resolve();
    },
  };

  return writer;
}

function createFakeAddressPauseStore(): FakeAddressPauseStore {
  const savedPauseList: StoredAddressPause[] = [];
  const loadNowList: number[] = [];
  const store: FakeAddressPauseStore = {
    verifyGate: null,
    loadGate: null,
    loadFailure: null,
    storedPauseList: [],
    savePauseFailure: null,
    savedPauseList,
    loadNowList,
    closeCallCount: 0,
    verifyCallCount: 0,
    verifySchema: async () => {
      store.verifyCallCount += 1;

      if (store.verifyGate !== null) {
        await store.verifyGate;
      }
    },
    loadActivePauseList: async (now) => {
      loadNowList.push(now);

      if (store.loadGate !== null) {
        await store.loadGate;
      }

      if (store.loadFailure !== null) {
        throw store.loadFailure;
      }

      return store.storedPauseList.filter((pause) => pause.pausedUntil > now);
    },
    savePause: (pause) => {
      if (store.savePauseFailure !== null) {
        return Promise.reject(store.savePauseFailure);
      }

      savedPauseList.push(pause);

      return Promise.resolve();
    },
    close: () => {
      store.closeCallCount += 1;

      return Promise.resolve();
    },
  };

  return store;
}

export {
  createFakeAddressPauseStore,
  createFakeKlineWriter,
  createGate,
  createStubAddressChannel,
  createStubAggregator,
  createStubHealthMonitor,
};
