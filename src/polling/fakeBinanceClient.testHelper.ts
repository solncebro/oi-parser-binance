import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type {
  AddressStateChange,
  ExchangeResponse,
  OpenInterestReading,
  RequestReport,
} from "../shared/oiParser.types.js";
import type {
  CreateFakeBinanceClientArgs,
  FakeBinanceClient,
  FakeOpenInterestReply,
  PendingRequest,
  RecordedChannelEvents,
} from "./fakeBinanceClient.testHelper.types.js";

const DEFAULT_TEST_SOURCE_ADDRESS = "10.0.0.1";
const DEFAULT_TEST_OPEN_INTEREST = 1000;

function createExchangeResponse<Value>(overrides: Partial<ExchangeResponse<Value>> = {}): ExchangeResponse<Value> {
  const now = Date.now();

  return {
    outcome: ExchangeOutcomeEnum.Ok,
    value: null,
    httpStatus: 200,
    usedWeight: null,
    retryAfterMs: null,
    errorCode: null,
    errorText: null,
    sentAt: now,
    receivedAt: now,
    ...overrides,
  };
}

function createOpenInterestOkResponse(
  symbol: string,
  openInterest: number = DEFAULT_TEST_OPEN_INTEREST,
): ExchangeResponse<OpenInterestReading> {
  const now = Date.now();

  return createExchangeResponse<OpenInterestReading>({
    value: { symbol, openInterest, exchangeTime: now },
    sentAt: now,
    receivedAt: now,
  });
}

function createFakeBinanceClient(args: CreateFakeBinanceClientArgs = {}): FakeBinanceClient {
  const replyQueueList: FakeOpenInterestReply[] = [];
  const pendingRequestList: PendingRequest[] = [];
  const requestedSymbolList: string[] = [];
  const requestTimeList: number[] = [];
  let isHanging = false;
  let responseDelayMs = 0;

  function fetchOpenInterest(symbol: string): Promise<ExchangeResponse<OpenInterestReading>> {
    requestedSymbolList.push(symbol);
    requestTimeList.push(Date.now());

    const reply = replyQueueList.shift();

    if (reply !== undefined) {
      return reply(symbol);
    }

    if (isHanging) {
      return new Promise((resolve) => {
        pendingRequestList.push({ symbol, resolve });
      });
    }

    if (responseDelayMs > 0) {
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve(createOpenInterestOkResponse(symbol));
        }, responseDelayMs);
      });
    }

    return Promise.resolve(createOpenInterestOkResponse(symbol));
  }

  const client: FakeBinanceClient = {
    sourceAddress: args.sourceAddress ?? DEFAULT_TEST_SOURCE_ADDRESS,
    requestedSymbolList,
    requestTimeList,
    destroyCallCount: 0,
    fetchOpenInterest,
    fetchTradingSymbolList(): Promise<ExchangeResponse<string[]>> {
      return Promise.resolve(createExchangeResponse<string[]>({ value: [] }));
    },
    fetchServerTime(): Promise<ExchangeResponse<number>> {
      return Promise.resolve(createExchangeResponse<number>({ value: Date.now() }));
    },
    destroy(): void {
      client.destroyCallCount += 1;
    },
    enqueueResponse(response: ExchangeResponse<OpenInterestReading>): void {
      replyQueueList.push(() => Promise.resolve(response));
    },
    enqueueReply(reply: FakeOpenInterestReply): void {
      replyQueueList.push(reply);
    },
    enqueueThrow(error: Error): void {
      replyQueueList.push(() => Promise.reject(error));
    },
    setResponseDelayMs(delayMs: number): void {
      responseDelayMs = delayMs;
    },
    hangAll(): void {
      isHanging = true;
    },
    releaseAll(response?: ExchangeResponse<OpenInterestReading>): void {
      isHanging = false;

      for (const pendingRequest of pendingRequestList.splice(0)) {
        pendingRequest.resolve(response ?? createOpenInterestOkResponse(pendingRequest.symbol));
      }
    },
    getPendingCount(): number {
      return pendingRequestList.length;
    },
  };

  return client;
}

function createRecordedChannelEvents(): RecordedChannelEvents {
  const events: RecordedChannelEvents = {
    requestReportList: [],
    stateChangeList: [],
    onRequestFinished(report: RequestReport): void {
      events.requestReportList.push(report);
    },
    onAddressStateChanged(change: AddressStateChange): void {
      events.stateChangeList.push(change);
    },
  };

  return events;
}

export { createExchangeResponse, createFakeBinanceClient, createOpenInterestOkResponse, createRecordedChannelEvents };
