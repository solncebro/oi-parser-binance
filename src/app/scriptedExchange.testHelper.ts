import { setTimeout as delay } from "node:timers/promises";

import { createExchangeResponse } from "../polling/fakeBinanceClient.testHelper.js";
import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { BinancePublicClient, ExchangeResponse, OpenInterestReading } from "../shared/oiParser.types.js";
import { ScriptedRequestKindEnum } from "./scriptedExchange.testHelper.types.js";
import type {
  BuildPollStepListArgs,
  CreateScriptedExchangeArgs,
  ScriptedExchange,
  ScriptedPollStep,
} from "./scriptedExchange.testHelper.types.js";

const DEFAULT_POLL_STEP_MS = 20_000;
const REJECTED_HTTP_STATUS = 400;
const INVALID_SYMBOL_ERROR_CODE = -1121;

function buildPollStepList(args: BuildPollStepListArgs): ScriptedPollStep[] {
  const stepMs = args.stepMs ?? DEFAULT_POLL_STEP_MS;

  return args.openInterestList.map((openInterest, index) => ({
    exchangeTime: args.baseTime + index * stepMs,
    openInterest,
  }));
}

function createScriptedExchange(args: CreateScriptedExchangeArgs): ScriptedExchange {
  const pollCountBySymbol = new Map<string, number>();

  function pickPollStep(symbol: string): ScriptedPollStep {
    const stepList = args.pollStepListBySymbol[symbol];

    if (stepList === undefined || stepList.length === 0) {
      throw new Error(`No scripted poll steps for ${symbol}`);
    }

    const pollCount = pollCountBySymbol.get(symbol) ?? 0;
    const step = stepList[Math.min(pollCount, stepList.length - 1)];

    pollCountBySymbol.set(symbol, pollCount + 1);

    if (step === undefined) {
      throw new Error(`No scripted poll step for ${symbol}`);
    }

    return step;
  }

  function createOpenInterestResponse(symbol: string, sourceAddress: string): ExchangeResponse<OpenInterestReading> {
    const scriptedReply = exchange.openInterestReplyBySourceAddress.get(sourceAddress);

    if (scriptedReply !== undefined) {
      return scriptedReply;
    }

    if (exchange.rejectedSymbolSet.has(symbol)) {
      return createExchangeResponse<OpenInterestReading>({
        outcome: ExchangeOutcomeEnum.Rejected,
        httpStatus: REJECTED_HTTP_STATUS,
        errorCode: INVALID_SYMBOL_ERROR_CODE,
        errorText: "Invalid symbol.",
      });
    }

    const step = pickPollStep(symbol);

    return createExchangeResponse<OpenInterestReading>({
      value: { symbol, openInterest: step.openInterest, exchangeTime: step.exchangeTime },
    });
  }

  function createClient(sourceAddress: string): BinancePublicClient {
    function record(kind: ScriptedRequestKindEnum, symbol: string | null): void {
      exchange.requestRecordList.push({ sourceAddress, kind, symbol, requestedAt: Date.now() });
    }

    async function replyToOpenInterest(symbol: string): Promise<ExchangeResponse<OpenInterestReading>> {
      const queuedReply = exchange.openInterestReplyQueueBySourceAddress.get(sourceAddress)?.shift();

      if (queuedReply !== undefined) {
        const sentAt = Date.now();

        await delay(queuedReply.delayMs);

        return { ...queuedReply.response, sentAt, receivedAt: Date.now() };
      }

      const response = createOpenInterestResponse(symbol, sourceAddress);

      if (exchange.responseDelayMs > 0) {
        await delay(exchange.responseDelayMs);
      }

      return response;
    }

    return {
      sourceAddress,
      async fetchOpenInterest(symbol: string): Promise<ExchangeResponse<OpenInterestReading>> {
        record(ScriptedRequestKindEnum.OpenInterest, symbol);
        exchange.inFlightOpenInterestCount += 1;
        exchange.maxInFlightOpenInterestCount = Math.max(
          exchange.maxInFlightOpenInterestCount,
          exchange.inFlightOpenInterestCount,
        );

        try {
          return await replyToOpenInterest(symbol);
        } finally {
          exchange.inFlightOpenInterestCount -= 1;
        }
      },
      async fetchTradingSymbolList(): Promise<ExchangeResponse<string[]>> {
        record(ScriptedRequestKindEnum.SymbolList, null);

        const reply =
          exchange.symbolListReplyBySourceAddress.get(sourceAddress) ??
          exchange.symbolListReply ??
          createExchangeResponse<string[]>({ value: [...exchange.symbolList] });

        if (exchange.symbolListGate !== null) {
          await exchange.symbolListGate;
        }

        return reply;
      },
      async fetchServerTime(): Promise<ExchangeResponse<number>> {
        record(ScriptedRequestKindEnum.ServerTime, null);

        const reply =
          exchange.serverTimeReplyBySourceAddress.get(sourceAddress) ??
          createExchangeResponse<number>({ value: Date.now() });

        if (exchange.serverTimeGate !== null) {
          await exchange.serverTimeGate;
        }

        return reply;
      },
      destroy(): void {
        exchange.destroyedAddressList.push(sourceAddress);
      },
    };
  }

  function countRequestList(sourceAddress: string | null, kind: ScriptedRequestKindEnum): number {
    return exchange.requestRecordList.filter(
      (record) => record.kind === kind && (sourceAddress === null || record.sourceAddress === sourceAddress),
    ).length;
  }

  function countSymbolRequestList(symbol: string): number {
    return exchange.requestRecordList.filter((record) => record.symbol === symbol).length;
  }

  function getPollCount(symbol: string): number {
    return pollCountBySymbol.get(symbol) ?? 0;
  }

  const exchange: ScriptedExchange = {
    symbolList: [...args.symbolList],
    symbolListReply: null,
    symbolListReplyBySourceAddress: new Map(),
    symbolListGate: null,
    serverTimeGate: null,
    responseDelayMs: 0,
    inFlightOpenInterestCount: 0,
    maxInFlightOpenInterestCount: 0,
    serverTimeReplyBySourceAddress: new Map(),
    openInterestReplyBySourceAddress: new Map(),
    openInterestReplyQueueBySourceAddress: new Map(),
    rejectedSymbolSet: new Set(),
    requestRecordList: [],
    destroyedAddressList: [],
    createClient,
    countRequestList,
    countSymbolRequestList,
    getPollCount,
  };

  return exchange;
}

export { buildPollStepList, createScriptedExchange };
