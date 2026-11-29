import { createExchangeResponse } from "../polling/fakeBinanceClient.testHelper.js";
import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { BinancePublicClient, ExchangeResponse, OpenInterestReading } from "../shared/oiParser.types.js";
import { DestroyReplyEnum } from "./destroyAwareExchange.testHelper.types.js";
import type { CreateDestroyAwareExchangeArgs, DestroyAwareExchange } from "./destroyAwareExchange.testHelper.types.js";
import { ScriptedRequestKindEnum } from "./scriptedExchange.testHelper.types.js";

const BANNED_HTTP_STATUS = 418;
const BANNED_ERROR_CODE = -1003;

function createDestroyAwareExchange(args: CreateDestroyAwareExchangeArgs): DestroyAwareExchange {
  function createReply<Value>(): ExchangeResponse<Value> {
    if (args.destroyReply === DestroyReplyEnum.Banned) {
      return createExchangeResponse<Value>({
        outcome: ExchangeOutcomeEnum.Banned,
        httpStatus: BANNED_HTTP_STATUS,
        value: null,
        retryAfterMs: args.bannedRetryAfterMs,
        errorCode: BANNED_ERROR_CODE,
        errorText: "IP banned",
      });
    }

    return createExchangeResponse<Value>({
      outcome: ExchangeOutcomeEnum.Failed,
      httpStatus: null,
      value: null,
      errorText: "socket closed by destroy",
    });
  }

  function createFailedReply<Value>(): ExchangeResponse<Value> {
    return createExchangeResponse<Value>({
      outcome: ExchangeOutcomeEnum.Failed,
      httpStatus: null,
      value: null,
      errorText: "client destroyed",
    });
  }

  function createClient(sourceAddress: string): BinancePublicClient {
    const baseClient = args.exchange.createClient(sourceAddress);
    const releaseList: (() => void)[] = [];
    let isDestroyed = false;

    function shouldHold(kind: ScriptedRequestKindEnum): boolean {
      return (
        destroyAware.holdKind === kind &&
        (destroyAware.holdSourceAddress === null || destroyAware.holdSourceAddress === sourceAddress)
      );
    }

    function answer<Value>(
      kind: ScriptedRequestKindEnum,
      forward: () => Promise<ExchangeResponse<Value>>,
    ): Promise<ExchangeResponse<Value>> {
      if (isDestroyed) {
        return Promise.resolve(createFailedReply<Value>());
      }

      if (!shouldHold(kind)) {
        return forward();
      }

      destroyAware.heldRequestList.push({ sourceAddress, kind });

      return new Promise<ExchangeResponse<Value>>((resolve) => {
        releaseList.push(() => {
          resolve(createReply<Value>());
        });
      });
    }

    return {
      sourceAddress,
      fetchOpenInterest: (symbol) =>
        answer<OpenInterestReading>(ScriptedRequestKindEnum.OpenInterest, () => baseClient.fetchOpenInterest(symbol)),
      fetchTradingSymbolList: () =>
        answer<string[]>(ScriptedRequestKindEnum.SymbolList, () => baseClient.fetchTradingSymbolList()),
      fetchServerTime: () => answer<number>(ScriptedRequestKindEnum.ServerTime, () => baseClient.fetchServerTime()),
      destroy: () => {
        const releaseNow = releaseList.splice(0);

        for (const release of releaseNow) {
          release();
        }

        isDestroyed = true;
        baseClient.destroy();
      },
    };
  }

  const destroyAware: DestroyAwareExchange = {
    exchange: { ...args.exchange, createClient },
    holdKind: null,
    holdSourceAddress: null,
    heldRequestList: [],
  };

  return destroyAware;
}

export { createDestroyAwareExchange };
