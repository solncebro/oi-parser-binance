import type { MinuteKlineAggregator, MinuteKlineChange, OiSample, SampleOutcome } from "../shared/oiParser.types.js";
import { getMinuteStart, MINUTE_MS } from "../shared/time.js";
import type {
  AcceptedOutcomeArgs,
  CreateMinuteKlineAggregatorArgs,
  KlineTransition,
  SymbolState,
} from "./minuteKlineAggregator.types.js";

function createKlineFromSample(sample: OiSample, time: number, isCreationAllowed: boolean): MinuteKlineChange {
  return {
    symbol: sample.symbol,
    time,
    open: sample.openInterest,
    high: sample.openInterest,
    low: sample.openInterest,
    close: sample.openInterest,
    isCreationAllowed,
  };
}

function createFilledKline(state: SymbolState, symbol: string, time: number): MinuteKlineChange {
  return {
    symbol,
    time,
    open: state.lastOpenInterest,
    high: state.lastOpenInterest,
    low: state.lastOpenInterest,
    close: state.lastOpenInterest,
    isCreationAllowed: true,
  };
}

function calculateMinuteLatenessMs(sample: OiSample): number | null {
  const latenessMs = sample.receivedAt - (getMinuteStart(sample.exchangeTime) + MINUTE_MS);

  return latenessMs > 0 ? latenessMs : null;
}

function createAcceptedOutcome(args: AcceptedOutcomeArgs): SampleOutcome {
  const { sample, changeList, filledMinuteCount, pollGapMs, newMinuteStart } = args;

  return {
    isNewValue: true,
    isValueChangedWithSameTime: false,
    changeList,
    filledMinuteCount,
    pollGapMs,
    valueAgeMs: sample.receivedAt - sample.exchangeTime,
    minuteLatenessMs: calculateMinuteLatenessMs(sample),
    newMinuteFirstValueDelayMs: newMinuteStart === null ? null : sample.receivedAt - newMinuteStart,
  };
}

function createSkippedOutcome(isValueChangedWithSameTime: boolean, pollGapMs: number): SampleOutcome {
  return {
    isNewValue: false,
    isValueChangedWithSameTime,
    changeList: [],
    filledMinuteCount: 0,
    pollGapMs,
    valueAgeMs: null,
    minuteLatenessMs: null,
    newMinuteFirstValueDelayMs: null,
  };
}

function extendCurrentKline(state: SymbolState, sample: OiSample): KlineTransition {
  state.kline.high = Math.max(state.kline.high, sample.openInterest);
  state.kline.low = Math.min(state.kline.low, sample.openInterest);
  state.kline.close = sample.openInterest;

  return { changeList: [{ ...state.kline }], filledMinuteCount: 0 };
}

function startNextKline(state: SymbolState, sample: OiSample, sampleMinute: number): KlineTransition {
  const changeList: MinuteKlineChange[] = [];
  const isCreationAllowed = !state.isObservationInterrupted;

  if (isCreationAllowed) {
    for (let time = state.kline.time + MINUTE_MS; time < sampleMinute; time += MINUTE_MS) {
      changeList.push(createFilledKline(state, sample.symbol, time));
    }
  }

  const filledMinuteCount = changeList.length;
  state.kline = createKlineFromSample(sample, sampleMinute, isCreationAllowed);
  changeList.push({ ...state.kline });

  return { changeList, filledMinuteCount };
}

function createMinuteKlineAggregator(args: CreateMinuteKlineAggregatorArgs): MinuteKlineAggregator {
  const { observationGapLimitMs } = args;
  const stateBySymbol = new Map<string, SymbolState>();

  function startSymbol(sample: OiSample): SampleOutcome {
    const kline = createKlineFromSample(sample, getMinuteStart(sample.exchangeTime), false);

    stateBySymbol.set(sample.symbol, {
      lastPolledAt: sample.receivedAt,
      lastExchangeTime: sample.exchangeTime,
      lastOpenInterest: sample.openInterest,
      isObservationInterrupted: false,
      kline,
    });

    return createAcceptedOutcome({
      sample,
      changeList: [{ ...kline }],
      filledMinuteCount: 0,
      pollGapMs: null,
      newMinuteStart: null,
    });
  }

  function applySample(sample: OiSample): SampleOutcome {
    const state = stateBySymbol.get(sample.symbol);

    if (state === undefined) {
      return startSymbol(sample);
    }

    const pollGapMs = Math.max(0, sample.receivedAt - state.lastPolledAt);

    if (pollGapMs > observationGapLimitMs) {
      state.isObservationInterrupted = true;
    }

    state.lastPolledAt = Math.max(state.lastPolledAt, sample.receivedAt);

    if (sample.exchangeTime <= state.lastExchangeTime) {
      const isValueChangedWithSameTime =
        sample.exchangeTime === state.lastExchangeTime && sample.openInterest !== state.lastOpenInterest;

      return createSkippedOutcome(isValueChangedWithSameTime, pollGapMs);
    }

    const sampleMinute = getMinuteStart(sample.exchangeTime);
    const isNewMinute = sampleMinute !== state.kline.time;
    const transition = isNewMinute ? startNextKline(state, sample, sampleMinute) : extendCurrentKline(state, sample);

    state.lastExchangeTime = sample.exchangeTime;
    state.lastOpenInterest = sample.openInterest;
    state.isObservationInterrupted = false;

    return createAcceptedOutcome({
      sample,
      changeList: transition.changeList,
      filledMinuteCount: transition.filledMinuteCount,
      pollGapMs,
      newMinuteStart: isNewMinute ? sampleMinute : null,
    });
  }

  function forgetSymbol(symbol: string): void {
    stateBySymbol.delete(symbol);
  }

  return { applySample, forgetSymbol };
}

export { createMinuteKlineAggregator };
