import { describe, expect, it } from "vitest";

import { AddressPauseReasonEnum, ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { AddressStateChange, ExchangeResponse } from "../shared/oiParser.types.js";
import { createAddressLimiter } from "./addressLimiter.js";
import { createExchangeResponse } from "./fakeBinanceClient.testHelper.js";

const NOW = 1_800_000_010_000;
const THRESHOLD = 2000;
const BURST_SIZE = 127;
const FAILURE_COUNT_BEFORE_BACKOFF = 20;
const REQUEST_TIMEOUT_MS = 4000;

function createLimiter(): ReturnType<typeof createAddressLimiter> {
  return createAddressLimiter({ sourceAddress: "10.0.0.1", weightPauseThreshold: THRESHOLD });
}

function createFailureSentAt(sentAt: number, receivedAt: number): ExchangeResponse<unknown> {
  return createExchangeResponse({
    outcome: ExchangeOutcomeEnum.Failed,
    httpStatus: null,
    errorText: "timeout",
    sentAt,
    receivedAt,
  });
}

function createOkSentAt(sentAt: number, receivedAt: number): ExchangeResponse<unknown> {
  return createExchangeResponse({ sentAt, receivedAt });
}

function registerBurst(
  limiter: ReturnType<typeof createAddressLimiter>,
  now: number,
  size: number,
): (AddressStateChange | null)[] {
  return Array.from({ length: size }, () =>
    limiter.registerResponse(createFailureSentAt(now - REQUEST_TIMEOUT_MS, now), now),
  );
}

describe("createAddressLimiter failure burst", () => {
  it("pauses for one second for a burst of simultaneous failures and reports it once", () => {
    const limiter = createLimiter();

    const changeList = registerBurst(limiter, NOW, BURST_SIZE);

    expect(changeList.slice(0, FAILURE_COUNT_BEFORE_BACKOFF - 1).every((change) => change === null)).toBe(true);
    expect(changeList[FAILURE_COUNT_BEFORE_BACKOFF - 1]).toMatchObject({
      reason: AddressPauseReasonEnum.FailureBackoff,
      pausedUntil: NOW + 1000,
    });
    expect(changeList.slice(FAILURE_COUNT_BEFORE_BACKOFF).every((change) => change === null)).toBe(true);
    expect(limiter.getPausedUntil()).toBe(NOW + 1000);
  });

  it("grows the pause only when a request sent after the previous pause ended fails", () => {
    const limiter = createLimiter();
    const expectedPauseMsList = [2000, 4000, 8000, 16_000, 30_000, 30_000];
    let now = NOW;

    registerBurst(limiter, now, BURST_SIZE);
    now = limiter.getPausedUntil() ?? now;

    for (const expectedPauseMs of expectedPauseMsList) {
      limiter.registerResponse(createFailureSentAt(now, now), now);

      expect(limiter.getPausedUntil()).toBe(now + expectedPauseMs);

      const staleChangeList = registerBurst(limiter, now, BURST_SIZE);

      expect(staleChangeList.every((change) => change === null)).toBe(true);
      expect(limiter.getPausedUntil()).toBe(now + expectedPauseMs);

      now += expectedPauseMs;
    }
  });

  it("does not start a new pause when the late failure was sent before the pause ended", () => {
    const limiter = createLimiter();

    registerBurst(limiter, NOW, BURST_SIZE);

    const pauseEnd = NOW + 1000;

    limiter.takeResumeChange(pauseEnd);
    limiter.registerResponse(createFailureSentAt(pauseEnd - 500, pauseEnd), pauseEnd);

    expect(limiter.getPausedUntil()).toBeNull();
    expect(limiter.isSendAllowed(pauseEnd)).toBe(true);
  });

  it("starts the series again after a successful response", () => {
    const limiter = createLimiter();

    registerBurst(limiter, NOW, BURST_SIZE);

    const firstPauseEnd = NOW + 1000;

    limiter.registerResponse(createFailureSentAt(firstPauseEnd, firstPauseEnd), firstPauseEnd);

    const secondPauseEnd = limiter.getPausedUntil() ?? firstPauseEnd;

    expect(secondPauseEnd).toBe(firstPauseEnd + 2000);

    limiter.takeResumeChange(secondPauseEnd);
    limiter.registerResponse(createOkSentAt(secondPauseEnd, secondPauseEnd), secondPauseEnd);

    const changeList = Array.from({ length: FAILURE_COUNT_BEFORE_BACKOFF }, () =>
      limiter.registerResponse(createFailureSentAt(secondPauseEnd, secondPauseEnd), secondPauseEnd),
    );

    expect(changeList.slice(0, FAILURE_COUNT_BEFORE_BACKOFF - 1).every((change) => change === null)).toBe(true);
    expect(changeList[FAILURE_COUNT_BEFORE_BACKOFF - 1]).toMatchObject({
      reason: AddressPauseReasonEnum.FailureBackoff,
      pausedUntil: secondPauseEnd + 1000,
    });
    expect(limiter.getPausedUntil()).toBe(secondPauseEnd + 1000);
  });

  it("replays the night case: late successes reset the series and the next pause is one second", () => {
    const limiter = createLimiter();
    const sentAt = NOW;
    const failureTime = NOW + REQUEST_TIMEOUT_MS;
    const successTime = NOW + 4080;
    const successSentAt = NOW + 4001;

    for (let i = 0; i < 104; i += 1) {
      limiter.registerResponse(createFailureSentAt(sentAt, failureTime), failureTime);
    }

    for (let i = 0; i < 19; i += 1) {
      limiter.registerResponse(createOkSentAt(successSentAt, successTime), successTime);
    }

    expect(limiter.getPausedUntil()).toBe(NOW + 5000);
    expect(limiter.isSendAllowed(NOW + 5001)).toBe(true);

    const nextTime = NOW + 5100;
    const nextSentAt = NOW + 5001;

    limiter.takeResumeChange(NOW + 5001);

    const changeList = Array.from({ length: FAILURE_COUNT_BEFORE_BACKOFF }, () =>
      limiter.registerResponse(createFailureSentAt(nextSentAt, nextTime), nextTime),
    );

    expect(changeList.slice(0, FAILURE_COUNT_BEFORE_BACKOFF - 1).every((change) => change === null)).toBe(true);
    expect(changeList[FAILURE_COUNT_BEFORE_BACKOFF - 1]).toMatchObject({
      reason: AddressPauseReasonEnum.FailureBackoff,
      pausedUntil: nextTime + 1000,
    });
    expect(limiter.getPausedUntil()).toBe(nextTime + 1000);
  });

  const rejectedOverridesList: Partial<ExchangeResponse<unknown>>[] = [
    { outcome: ExchangeOutcomeEnum.Rejected, httpStatus: 400, errorCode: -1102 },
    { outcome: ExchangeOutcomeEnum.Rejected, httpStatus: 400, errorCode: null },
  ];

  it.each(rejectedOverridesList)(
    "counts a rejected response with code $errorCode into the series like a failure",
    (overrides) => {
      const limiter = createLimiter();
      const changeList = Array.from({ length: FAILURE_COUNT_BEFORE_BACKOFF }, () =>
        limiter.registerResponse(
          createExchangeResponse({ ...overrides, sentAt: NOW - REQUEST_TIMEOUT_MS, receivedAt: NOW }),
          NOW,
        ),
      );

      expect(changeList.slice(0, FAILURE_COUNT_BEFORE_BACKOFF - 1).every((change) => change === null)).toBe(true);
      expect(changeList[FAILURE_COUNT_BEFORE_BACKOFF - 1]).toMatchObject({
        reason: AddressPauseReasonEnum.FailureBackoff,
        pausedUntil: NOW + 1000,
      });
    },
  );
});
