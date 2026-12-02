import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMinuteKlineAggregator } from "../aggregation/minuteKlineAggregator.js";
import type { MinuteKlineChange } from "../shared/oiParser.types.js";
import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import {
  createSweepFixture,
  createSymbolList,
  getFirstClient,
  getFirstWorker,
  START_TIME,
} from "./addressWorker.sweep.testHelper.js";
import { createExchangeResponse, createOpenInterestOkResponse } from "./fakeBinanceClient.testHelper.js";

const OBSERVATION_GAP_LIMIT_MS = 30_000;
const LAST_SWEEP_FROM_MS = 57_000;
const LAST_SWEEP_TO_MS = 59_000;
const NEXT_MINUTE_RESPONSE_DELAY_MS = 1000;
const NEXT_MINUTE_START = START_TIME + 60_000;

describe("createAddressWorker in sweep mode with the minute kline aggregator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the right to create the row of the new minute after a failed request on one address", async () => {
    const aggregator = createMinuteKlineAggregator({ observationGapLimitMs: OBSERVATION_GAP_LIMIT_MS });
    const changeList: MinuteKlineChange[] = [];
    const fixture = createSweepFixture({
      addressCount: 1,
      symbolCount: 5,
      weightBudgetPerAddress: 24,
      onSample: (sample) => {
        changeList.push(...aggregator.applySample(sample).changeList);
      },
    });
    const client = getFirstClient(fixture);
    const worker = getFirstWorker(fixture);
    const failedSymbol = createSymbolList(5)[0] ?? "";
    let isFailureDone = false;
    let replyDelayMs = 0;

    for (let index = 0; index < 200; index += 1) {
      client.enqueueReply((symbol) => {
        const now = Date.now();
        const isFailureMoment = now >= START_TIME + LAST_SWEEP_FROM_MS && now < START_TIME + LAST_SWEEP_TO_MS;

        if (symbol === failedSymbol && isFailureMoment && !isFailureDone) {
          isFailureDone = true;

          return Promise.resolve(
            createExchangeResponse({ outcome: ExchangeOutcomeEnum.Failed, httpStatus: null, errorText: "socket" }),
          );
        }

        if (replyDelayMs === 0) {
          return Promise.resolve(createOpenInterestOkResponse(symbol));
        }

        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(createOpenInterestOkResponse(symbol));
          }, replyDelayMs);
        });
      });
    }

    worker.start();
    await vi.advanceTimersByTimeAsync(60_000);
    replyDelayMs = NEXT_MINUTE_RESPONSE_DELAY_MS;
    await vi.advanceTimersByTimeAsync(5000);
    await worker.stop();

    const nextMinuteChangeList = changeList.filter((change) => change.time === NEXT_MINUTE_START);
    const failedSymbolChange = nextMinuteChangeList.find((change) => change.symbol === failedSymbol);

    expect(isFailureDone).toBe(true);
    expect(nextMinuteChangeList).toHaveLength(5);
    expect(failedSymbolChange?.isCreationAllowed).toBe(true);
  });
});
