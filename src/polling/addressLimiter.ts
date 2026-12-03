import { AddressPauseReasonEnum, ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { AddressStateChange, ExchangeResponse } from "../shared/oiParser.types.js";
import { getMinuteStart, MINUTE_MS } from "../shared/time.js";
import type {
  AddressLimiter,
  CreateAddressLimiterArgs,
  ExchangePause,
  PauseCandidate,
} from "./addressLimiter.types.js";
import { INVALID_SYMBOL_ERROR_CODE } from "./exchangeErrorCode.js";

const WEIGHT_PAUSE_MARGIN_MS = 1000;
const BAN_MARGIN_MS = 1000;
const MINIMUM_RATE_LIMIT_PAUSE_MS = 1000;
const FORBIDDEN_PAUSE_MS = 300_000;
const FAILURE_COUNT_BEFORE_BACKOFF = 20;
const FAILURE_BACKOFF_START_MS = 1000;
const FAILURE_BACKOFF_MAX_MS = 30_000;
const RATE_LIMIT_WITHOUT_RETRY_MINUTE_COUNT = 2;

function describeResponse(response: ExchangeResponse<unknown>): string {
  const httpStatusText = response.httpStatus === null ? "none" : String(response.httpStatus);
  const usedWeightText = response.usedWeight === null ? "unknown" : String(response.usedWeight);

  return `HTTP ${httpStatusText}, used weight ${usedWeightText}`;
}

function pickLongerPause(first: PauseCandidate | null, second: PauseCandidate | null): PauseCandidate | null {
  if (first === null) {
    return second;
  }

  if (second === null) {
    return first;
  }

  return second.until > first.until ? second : first;
}

function createAddressLimiter(args: CreateAddressLimiterArgs): AddressLimiter {
  const { sourceAddress, weightPauseThreshold } = args;
  let pausedUntil: number | null = null;
  let pauseReason: AddressPauseReasonEnum | null = null;
  let exchangePausedUntil: number | null = null;
  let exchangePauseReason: AddressPauseReasonEnum | null = null;
  let isDisabledForever = false;
  let failureCount = 0;
  let failureBackoffStep = 0;
  let failureBackoffUntil: number | null = null;

  function createChange(
    reason: AddressPauseReasonEnum,
    changePausedUntil: number | null,
    detail: string | null,
  ): AddressStateChange {
    return { sourceAddress, reason, pausedUntil: changePausedUntil, isResumed: false, detail };
  }

  function isFailureLike(response: ExchangeResponse<unknown>): boolean {
    if (response.outcome === ExchangeOutcomeEnum.Failed) {
      return true;
    }

    return response.outcome === ExchangeOutcomeEnum.Rejected && response.errorCode !== INVALID_SYMBOL_ERROR_CODE;
  }

  function resetFailureSeries(): void {
    failureCount = 0;
    failureBackoffStep = 0;
    failureBackoffUntil = null;
  }

  function updateFailureCount(response: ExchangeResponse<unknown>): void {
    if (isFailureLike(response)) {
      failureCount += 1;

      return;
    }

    if (response.outcome === ExchangeOutcomeEnum.Ok || response.outcome === ExchangeOutcomeEnum.Rejected) {
      resetFailureSeries();
    }
  }

  function isSentBeforeBackoffEnd(response: ExchangeResponse<unknown>): boolean {
    return failureBackoffUntil !== null && response.sentAt < failureBackoffUntil;
  }

  function takeFailureCandidate(response: ExchangeResponse<unknown>, now: number): PauseCandidate | null {
    if (failureCount < FAILURE_COUNT_BEFORE_BACKOFF || isSentBeforeBackoffEnd(response)) {
      return null;
    }

    const backoffMs = Math.min(FAILURE_BACKOFF_MAX_MS, FAILURE_BACKOFF_START_MS * 2 ** failureBackoffStep);

    failureBackoffStep += 1;
    failureBackoffUntil = now + backoffMs;

    return {
      until: now + backoffMs,
      reason: AddressPauseReasonEnum.FailureBackoff,
      detail: `${String(failureCount)} failures in a row, backoff ${String(backoffMs)} ms, ${describeResponse(response)}`,
    };
  }

  function buildRateLimitedCandidate(response: ExchangeResponse<unknown>, now: number): PauseCandidate {
    if (response.retryAfterMs === null) {
      return {
        until: getMinuteStart(now) + RATE_LIMIT_WITHOUT_RETRY_MINUTE_COUNT * MINUTE_MS,
        reason: AddressPauseReasonEnum.RateLimited,
        detail: `${describeResponse(response)}, no retry-after, paused for two minutes`,
      };
    }

    const pauseMs = Math.max(response.retryAfterMs, MINIMUM_RATE_LIMIT_PAUSE_MS);

    return {
      until: now + pauseMs,
      reason: AddressPauseReasonEnum.RateLimited,
      detail: `${describeResponse(response)}, retry-after ${String(response.retryAfterMs)} ms, paused for ${String(pauseMs)} ms`,
    };
  }

  function buildOutcomeCandidate(response: ExchangeResponse<unknown>, now: number): PauseCandidate | null {
    switch (response.outcome) {
      case ExchangeOutcomeEnum.Banned:
        return {
          until: now + (response.retryAfterMs ?? 0) + BAN_MARGIN_MS,
          reason: AddressPauseReasonEnum.Banned,
          detail: `${describeResponse(response)}, retry-after ${String(response.retryAfterMs)} ms`,
        };
      case ExchangeOutcomeEnum.RateLimited:
        return buildRateLimitedCandidate(response, now);
      case ExchangeOutcomeEnum.Forbidden:
        return {
          until: now + FORBIDDEN_PAUSE_MS,
          reason: AddressPauseReasonEnum.Forbidden,
          detail: `${describeResponse(response)}, paused for ${String(FORBIDDEN_PAUSE_MS)} ms`,
        };
      case ExchangeOutcomeEnum.Failed:
        return takeFailureCandidate(response, now);
      case ExchangeOutcomeEnum.Rejected:
        return isFailureLike(response) ? takeFailureCandidate(response, now) : null;
      case ExchangeOutcomeEnum.Ok:
        return null;
    }
  }

  function buildWeightCandidate(response: ExchangeResponse<unknown>, now: number): PauseCandidate | null {
    if (response.usedWeight === null || response.usedWeight < weightPauseThreshold) {
      return null;
    }

    if (getMinuteStart(response.sentAt) !== getMinuteStart(now)) {
      return null;
    }

    return {
      until: getMinuteStart(now) + MINUTE_MS + WEIGHT_PAUSE_MARGIN_MS,
      reason: AddressPauseReasonEnum.WeightThreshold,
      detail: `used weight ${String(response.usedWeight)} reached threshold ${String(weightPauseThreshold)}, ${describeResponse(response)}`,
    };
  }

  function disableForever(response: ExchangeResponse<unknown>): AddressStateChange {
    isDisabledForever = true;
    pausedUntil = null;
    pauseReason = null;
    exchangePausedUntil = null;
    exchangePauseReason = null;

    return createChange(
      AddressPauseReasonEnum.Banned,
      null,
      `${describeResponse(response)}, banned without retry-after, address disabled until restart`,
    );
  }

  function applyCandidate(candidate: PauseCandidate): AddressStateChange | null {
    if (pausedUntil !== null && candidate.until <= pausedUntil) {
      return null;
    }

    const previousReason = pausedUntil === null ? null : pauseReason;

    pausedUntil = candidate.until;
    pauseReason = candidate.reason;

    if (previousReason === candidate.reason) {
      return null;
    }

    return createChange(candidate.reason, candidate.until, candidate.detail);
  }

  function isExchangeOutcome(outcome: ExchangeOutcomeEnum): boolean {
    return (
      outcome === ExchangeOutcomeEnum.Banned ||
      outcome === ExchangeOutcomeEnum.RateLimited ||
      outcome === ExchangeOutcomeEnum.Forbidden
    );
  }

  function isExchangeReason(reason: AddressPauseReasonEnum): boolean {
    return (
      reason === AddressPauseReasonEnum.Banned ||
      reason === AddressPauseReasonEnum.RateLimited ||
      reason === AddressPauseReasonEnum.Forbidden
    );
  }

  function applyExchangeCandidate(until: number, reason: AddressPauseReasonEnum): void {
    if (exchangePausedUntil !== null && until <= exchangePausedUntil) {
      return;
    }

    exchangePausedUntil = until;
    exchangePauseReason = reason;
  }

  function createResumeChange(reason: AddressPauseReasonEnum): AddressStateChange {
    return {
      sourceAddress,
      reason,
      pausedUntil: null,
      isResumed: true,
      detail: null,
    };
  }

  function dropExpiredPause(now: number): AddressPauseReasonEnum | null {
    if (pausedUntil === null || now < pausedUntil) {
      return null;
    }

    const droppedReason = pauseReason;

    pausedUntil = null;
    pauseReason = null;

    return droppedReason;
  }

  function isSendAllowed(now: number): boolean {
    if (isDisabledForever) {
      return false;
    }

    return pausedUntil === null || now >= pausedUntil;
  }

  function registerResponse(response: ExchangeResponse<unknown>, now: number): AddressStateChange | null {
    if (isDisabledForever) {
      return null;
    }

    const droppedReason = dropExpiredPause(now);

    if (response.outcome === ExchangeOutcomeEnum.Banned && response.retryAfterMs === null) {
      return disableForever(response);
    }

    updateFailureCount(response);

    const outcomeCandidate = buildOutcomeCandidate(response, now);

    if (outcomeCandidate !== null && isExchangeOutcome(response.outcome)) {
      applyExchangeCandidate(outcomeCandidate.until, outcomeCandidate.reason);
    }

    const candidate = pickLongerPause(outcomeCandidate, buildWeightCandidate(response, now));

    const candidateChange = candidate === null ? null : applyCandidate(candidate);

    if (candidateChange !== null || droppedReason === null) {
      return candidateChange;
    }

    return createResumeChange(droppedReason);
  }

  function takeResumeChange(now: number): AddressStateChange | null {
    if (isDisabledForever || pausedUntil === null || pauseReason === null || now < pausedUntil) {
      return null;
    }

    const resumedReason = pauseReason;

    pausedUntil = null;
    pauseReason = null;

    return createResumeChange(resumedReason);
  }

  function restorePause(restoredPausedUntil: number, reason: AddressPauseReasonEnum): void {
    if (isDisabledForever) {
      return;
    }

    if (isExchangeReason(reason)) {
      applyExchangeCandidate(restoredPausedUntil, reason);
    }

    if (pausedUntil !== null && restoredPausedUntil <= pausedUntil) {
      return;
    }

    pausedUntil = restoredPausedUntil;
    pauseReason = reason;
  }

  function getExchangePause(now: number): ExchangePause | null {
    if (isDisabledForever) {
      return { reason: AddressPauseReasonEnum.Banned, pausedUntil: null };
    }

    if (exchangePausedUntil === null || exchangePauseReason === null || exchangePausedUntil <= now) {
      return null;
    }

    return { reason: exchangePauseReason, pausedUntil: exchangePausedUntil };
  }

  function getPausedUntil(): number | null {
    return pausedUntil;
  }

  function isDisabled(): boolean {
    return isDisabledForever;
  }

  return {
    isSendAllowed,
    registerResponse,
    takeResumeChange,
    restorePause,
    getExchangePause,
    getPausedUntil,
    isDisabled,
  };
}

export { createAddressLimiter };
