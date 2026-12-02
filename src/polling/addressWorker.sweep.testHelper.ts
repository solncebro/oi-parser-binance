import pino from "pino";
import type { Logger } from "pino";

import { ExchangeOutcomeEnum, SweepResultEnum } from "../shared/oiParser.types.js";
import { createAddressChannel } from "./addressChannel.js";
import { createAddressLimiter } from "./addressLimiter.js";
import { createAddressWorker } from "./addressWorker.js";
import type { AddressWorker } from "./addressWorker.types.js";
import type { CreateSweepFixtureArgs, RestoredCounter, SweepFixture } from "./addressWorker.sweep.testHelper.types.js";
import {
  createExchangeResponse,
  createFakeBinanceClient,
  createOpenInterestOkResponse,
  createRecordedChannelEvents,
} from "./fakeBinanceClient.testHelper.js";
import type { FakeBinanceClient } from "./fakeBinanceClient.testHelper.types.js";
import { createSymbolQueue } from "./symbolQueue.js";

const START_TIME = 1_800_000_000_000;
const DENSE_WINDOW_START_MS = 2400;
const DENSE_WINDOW_END_MS = 7600;
const DENSE_SWEEP_SHARE_PERCENT = 50;
const END_GUARD_MS = 2000;
const MAX_IN_FLIGHT_COUNT = 128;

function createLogger(logLineList: Record<string, unknown>[]): Logger {
  return pino(
    { level: "debug" },
    {
      write(line: string): void {
        logLineList.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  );
}

function createSymbolList(symbolCount: number): string[] {
  return Array.from({ length: symbolCount }, (_unused, index) => `SYM${String(index).padStart(3, "0")}USDT`);
}

function createSweepFixture(args: CreateSweepFixtureArgs): SweepFixture {
  const queue = createSymbolQueue();
  const logLineList: Record<string, unknown>[] = [];
  const unavailableDetailList: string[] = [];
  const restoredCount: RestoredCounter = { value: 0 };
  const clientList = Array.from({ length: args.addressCount }, (_unused, index) =>
    createFakeBinanceClient({ sourceAddress: `10.0.0.${String(index + 1)}` }),
  );
  const eventsList = clientList.map(() => createRecordedChannelEvents());
  const resultListByAddress: SweepResultEnum[][] = clientList.map(() => []);
  const durationListByAddress: number[][] = clientList.map(() => []);
  const carriedOverListByAddress: number[][] = clientList.map(() => []);
  const workerList = clientList.map((client, addressIndex) =>
    createAddressWorker({
      channel: createAddressChannel({
        client,
        limiter: createAddressLimiter({ sourceAddress: client.sourceAddress, weightPauseThreshold: 2000 }),
        events: eventsList[addressIndex] ?? createRecordedChannelEvents(),
        maxInFlightCount: args.maxInFlightCount ?? MAX_IN_FLIGHT_COUNT,
      }),
      queue,
      weightBudgetPerAddress: args.weightBudgetPerAddress,
      logger: createLogger(logLineList),
      onSample: args.onSample ?? (() => undefined),
      sweep: {
        addressIndex,
        addressCount: args.addressCount,
        denseWindowStartMs: DENSE_WINDOW_START_MS,
        denseWindowEndMs: DENSE_WINDOW_END_MS,
        denseSweepSharePercent: DENSE_SWEEP_SHARE_PERCENT,
        endGuardMs: END_GUARD_MS,
        maxInFlightCount: args.maxInFlightCount ?? MAX_IN_FLIGHT_COUNT,
        onSweepResult: (result) => {
          resultListByAddress[addressIndex]?.push(result);
        },
        onSweepDuration: (durationMs) => {
          durationListByAddress[addressIndex]?.push(durationMs);
        },
        onSweepCarriedOver: (count) => {
          carriedOverListByAddress[addressIndex]?.push(count);
        },
        onScheduleUnavailable: (detail) => {
          unavailableDetailList.push(detail);
        },
        onScheduleRestored: () => {
          restoredCount.value += 1;
        },
      },
    }),
  );

  queue.replaceSymbolList(createSymbolList(args.symbolCount));

  return {
    clientList,
    workerList,
    eventsList,
    queue,
    resultListByAddress,
    durationListByAddress,
    carriedOverListByAddress,
    unavailableDetailList,
    restoredCount,
    logLineList,
  };
}

function enqueueFailureForSymbol(client: FakeBinanceClient, symbol: string, replyCount: number): void {
  for (let index = 0; index < replyCount; index += 1) {
    client.enqueueReply((requestedSymbol) =>
      Promise.resolve(
        requestedSymbol === symbol
          ? createExchangeResponse({ outcome: ExchangeOutcomeEnum.Failed, httpStatus: null, errorText: "socket" })
          : createOpenInterestOkResponse(requestedSymbol),
      ),
    );
  }
}

function enqueueFailures(client: FakeBinanceClient, failureCount: number): void {
  for (let index = 0; index < failureCount; index += 1) {
    client.enqueueResponse(
      createExchangeResponse({ outcome: ExchangeOutcomeEnum.Failed, httpStatus: null, errorText: "socket" }),
    );
  }
}

function getFirstClient(fixture: SweepFixture): FakeBinanceClient {
  const client = fixture.clientList[0];

  if (client === undefined) {
    throw new Error("The fixture has no client");
  }

  return client;
}

function getFirstWorker(fixture: SweepFixture): AddressWorker {
  const worker = fixture.workerList[0];

  if (worker === undefined) {
    throw new Error("The fixture has no worker");
  }

  return worker;
}

function countRequestsInMinute(timeList: number[], minuteIndex: number): number {
  return timeList.filter(
    (time) => time >= START_TIME + minuteIndex * 60_000 && time < START_TIME + (minuteIndex + 1) * 60_000,
  ).length;
}

export {
  countRequestsInMinute,
  createLogger,
  createSweepFixture,
  createSymbolList,
  DENSE_SWEEP_SHARE_PERCENT,
  DENSE_WINDOW_END_MS,
  DENSE_WINDOW_START_MS,
  END_GUARD_MS,
  enqueueFailureForSymbol,
  enqueueFailures,
  getFirstClient,
  getFirstWorker,
  MAX_IN_FLIGHT_COUNT,
  START_TIME,
};
