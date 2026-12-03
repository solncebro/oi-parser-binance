import { describe, expect, it } from "vitest";

import { AddressPauseReasonEnum, ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { ExchangeResponse } from "../shared/oiParser.types.js";
import { createAddressLimiter } from "./addressLimiter.js";
import { INVALID_SYMBOL_ERROR_CODE } from "./exchangeErrorCode.js";
import { createExchangeResponse } from "./fakeBinanceClient.testHelper.js";

const MINUTE_START = 1_800_000_000_000;
const NOW = MINUTE_START + 10_000;
const THRESHOLD = 2000;
const FAILURE_COUNT_BEFORE_BACKOFF = 20;
const FAILURES_BEFORE_THE_LAST = FAILURE_COUNT_BEFORE_BACKOFF - 1;

function createLimiter(): ReturnType<typeof createAddressLimiter> {
  return createAddressLimiter({ sourceAddress: "10.0.0.1", weightPauseThreshold: THRESHOLD });
}

function createResponseAt(now: number, overrides: Partial<ExchangeResponse<unknown>>): ExchangeResponse<unknown> {
  return createExchangeResponse({ sentAt: now - 50, receivedAt: now, ...overrides });
}

describe("createAddressLimiter weight threshold", () => {
  it("pauses until the start of the next minute plus one second at exactly the threshold", () => {
    const limiter = createLimiter();

    const change = limiter.registerResponse(createResponseAt(NOW, { usedWeight: THRESHOLD }), NOW);

    expect(change).toMatchObject({
      sourceAddress: "10.0.0.1",
      reason: AddressPauseReasonEnum.WeightThreshold,
      pausedUntil: MINUTE_START + 61_000,
      isResumed: false,
    });
    expect(change?.detail).toContain("2000");
    expect(limiter.getPausedUntil()).toBe(MINUTE_START + 61_000);
    expect(limiter.isSendAllowed(MINUTE_START + 60_999)).toBe(false);
    expect(limiter.isSendAllowed(MINUTE_START + 61_000)).toBe(true);
  });

  it("does nothing one unit below the threshold", () => {
    const limiter = createLimiter();

    const change = limiter.registerResponse(createResponseAt(NOW, { usedWeight: THRESHOLD - 1 }), NOW);

    expect(change).toBeNull();
    expect(limiter.getPausedUntil()).toBeNull();
    expect(limiter.isSendAllowed(NOW)).toBe(true);
  });

  it("ignores the used weight header of a request sent in the previous minute", () => {
    const limiter = createLimiter();
    const now = MINUTE_START + 50;

    const change = limiter.registerResponse(
      createExchangeResponse({ usedWeight: 2100, sentAt: MINUTE_START - 100, receivedAt: now }),
      now,
    );

    expect(change).toBeNull();
    expect(limiter.isSendAllowed(now)).toBe(true);
  });

  it("does nothing when the used weight is missing", () => {
    const limiter = createLimiter();

    expect(limiter.registerResponse(createResponseAt(NOW, {}), NOW)).toBeNull();
  });

  it("counts a failure and pauses by weight when a failed response has a high used weight", () => {
    const limiter = createLimiter();
    const failedResponse = createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Failed, httpStatus: null });

    for (let i = 0; i < FAILURES_BEFORE_THE_LAST; i += 1) {
      limiter.registerResponse(failedResponse, NOW);
    }

    const change = limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Failed, httpStatus: null, usedWeight: 2050 }),
      NOW,
    );

    expect(change).toMatchObject({
      reason: AddressPauseReasonEnum.WeightThreshold,
      pausedUntil: MINUTE_START + 61_000,
    });

    const resumeTime = MINUTE_START + 61_000;

    limiter.takeResumeChange(resumeTime);

    const nextChange = limiter.registerResponse(
      createResponseAt(resumeTime, { outcome: ExchangeOutcomeEnum.Failed, httpStatus: null }),
      resumeTime,
    );

    expect(nextChange).toMatchObject({
      reason: AddressPauseReasonEnum.FailureBackoff,
      pausedUntil: resumeTime + 2000,
    });
  });

  it("pauses by weight on a rejected response with a high used weight", () => {
    const limiter = createLimiter();

    const change = limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Rejected, usedWeight: 2050 }),
      NOW,
    );

    expect(change?.reason).toBe(AddressPauseReasonEnum.WeightThreshold);
  });
});

describe("createAddressLimiter rate limit", () => {
  it("pauses for the retry-after period after 429 with 17 seconds", () => {
    const limiter = createLimiter();

    const change = limiter.registerResponse(
      createResponseAt(NOW, {
        outcome: ExchangeOutcomeEnum.RateLimited,
        httpStatus: 429,
        retryAfterMs: 17_000,
      }),
      NOW,
    );

    expect(change).toMatchObject({
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: NOW + 17_000,
      isResumed: false,
    });
    expect(change?.detail).toContain("429");
    expect(change?.detail).toContain("17000");
  });

  it("pauses for at least one second when retry-after is shorter", () => {
    const limiter = createLimiter();

    limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 200 }),
      NOW,
    );

    expect(limiter.getPausedUntil()).toBe(NOW + 1000);
  });

  it("pauses until the start of the minute plus two minutes after 429 without retry-after", () => {
    const limiter = createLimiter();

    const change = limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429 }),
      NOW,
    );

    expect(change?.reason).toBe(AddressPauseReasonEnum.RateLimited);
    expect(change?.pausedUntil).toBe(MINUTE_START + 120_000);
  });
});

describe("createAddressLimiter ban", () => {
  it("pauses until retry-after plus one second after 418 with a period", () => {
    const limiter = createLimiter();

    const change = limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Banned, httpStatus: 418, retryAfterMs: 120_000 }),
      NOW,
    );

    expect(change).toMatchObject({
      reason: AddressPauseReasonEnum.Banned,
      pausedUntil: NOW + 121_000,
      isResumed: false,
    });
    expect(limiter.isDisabled()).toBe(false);
  });

  it("disables the address forever after 418 without a period", () => {
    const limiter = createLimiter();

    const change = limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Banned, httpStatus: 418 }),
      NOW,
    );

    expect(change).toMatchObject({
      reason: AddressPauseReasonEnum.Banned,
      pausedUntil: null,
      isResumed: false,
    });
    expect(limiter.isDisabled()).toBe(true);
    expect(limiter.getPausedUntil()).toBeNull();
    expect(limiter.isSendAllowed(NOW)).toBe(false);
    expect(limiter.isSendAllowed(NOW + 10 ** 12)).toBe(false);
  });

  it("keeps a disabled address disabled whatever comes next", () => {
    const limiter = createLimiter();
    limiter.registerResponse(createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Banned, httpStatus: 418 }), NOW);

    const secondChange = limiter.registerResponse(
      createResponseAt(NOW + 1000, { outcome: ExchangeOutcomeEnum.Ok }),
      NOW + 1000,
    );

    expect(secondChange).toBeNull();
    expect(limiter.takeResumeChange(NOW + 10 ** 12)).toBeNull();
    expect(limiter.isDisabled()).toBe(true);
    expect(limiter.isSendAllowed(NOW + 10 ** 12)).toBe(false);
  });
});

describe("createAddressLimiter forbidden", () => {
  it("pauses for five minutes after 403", () => {
    const limiter = createLimiter();

    const change = limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Forbidden, httpStatus: 403 }),
      NOW,
    );

    expect(change).toMatchObject({
      reason: AddressPauseReasonEnum.Forbidden,
      pausedUntil: NOW + 300_000,
    });
  });
});

describe("createAddressLimiter failures in a row", () => {
  it("starts the backoff at the twentieth failure and doubles it up to thirty seconds", () => {
    const limiter = createLimiter();
    const expectedPauseMsList = [
      ...Array.from({ length: FAILURES_BEFORE_THE_LAST }, () => null),
      1000,
      2000,
      4000,
      8000,
      16_000,
      30_000,
      30_000,
    ];
    let now = NOW;

    for (const expectedPauseMs of expectedPauseMsList) {
      limiter.takeResumeChange(now);
      limiter.registerResponse(
        createResponseAt(now, {
          outcome: ExchangeOutcomeEnum.Failed,
          httpStatus: null,
          errorText: "socket",
          sentAt: now,
        }),
        now,
      );

      const pausedUntil = limiter.getPausedUntil();

      if (expectedPauseMs === null) {
        expect(pausedUntil).toBeNull();
      } else {
        expect(pausedUntil).toBe(now + expectedPauseMs);
      }

      now = pausedUntil ?? now + 10;
    }
  });

  it("reports the backoff once with the failure backoff reason", () => {
    const limiter = createLimiter();
    const failedResponse = createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Failed, httpStatus: null });
    const changeList = Array.from({ length: FAILURE_COUNT_BEFORE_BACKOFF + 1 }, () =>
      limiter.registerResponse(failedResponse, NOW),
    );

    expect(changeList.slice(0, FAILURES_BEFORE_THE_LAST).every((change) => change === null)).toBe(true);
    expect(changeList[FAILURES_BEFORE_THE_LAST]).toMatchObject({
      reason: AddressPauseReasonEnum.FailureBackoff,
      pausedUntil: NOW + 1000,
    });
    expect(changeList[FAILURES_BEFORE_THE_LAST]?.detail).toContain("20 failures");
    expect(changeList[FAILURE_COUNT_BEFORE_BACKOFF]).toBeNull();
    expect(limiter.getPausedUntil()).toBe(NOW + 1000);
  });

  const resettingOverridesList: Partial<ExchangeResponse<unknown>>[] = [
    { outcome: ExchangeOutcomeEnum.Ok },
    { outcome: ExchangeOutcomeEnum.Rejected, httpStatus: 400, errorCode: INVALID_SYMBOL_ERROR_CODE },
  ];

  it.each(resettingOverridesList)("resets the failure counter on $outcome with code $errorCode", (overrides) => {
    const limiter = createLimiter();
    const failedResponse = createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Failed, httpStatus: null });

    for (let i = 0; i < FAILURES_BEFORE_THE_LAST; i += 1) {
      limiter.registerResponse(failedResponse, NOW);
    }

    limiter.registerResponse(createResponseAt(NOW, overrides), NOW);

    for (let i = 0; i < FAILURES_BEFORE_THE_LAST; i += 1) {
      expect(limiter.registerResponse(failedResponse, NOW)).toBeNull();
    }

    expect(limiter.getPausedUntil()).toBeNull();
    expect(limiter.registerResponse(failedResponse, NOW)?.reason).toBe(AddressPauseReasonEnum.FailureBackoff);
  });
});

describe("createAddressLimiter pause rules", () => {
  it("never shortens a pause", () => {
    const limiter = createLimiter();
    limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Banned, httpStatus: 418, retryAfterMs: 120_000 }),
      NOW,
    );

    const change = limiter.registerResponse(
      createResponseAt(NOW + 1000, {
        outcome: ExchangeOutcomeEnum.RateLimited,
        httpStatus: 429,
        retryAfterMs: 5000,
      }),
      NOW + 1000,
    );

    expect(change).toBeNull();
    expect(limiter.getPausedUntil()).toBe(NOW + 121_000);
  });

  it("stays silent when the same reason repeats during the same pause", () => {
    const limiter = createLimiter();
    const rateLimitedResponse = createResponseAt(NOW, {
      outcome: ExchangeOutcomeEnum.RateLimited,
      httpStatus: 429,
      retryAfterMs: 17_000,
    });

    const firstChange = limiter.registerResponse(rateLimitedResponse, NOW);
    const secondChange = limiter.registerResponse(rateLimitedResponse, NOW + 1000);

    expect(firstChange?.reason).toBe(AddressPauseReasonEnum.RateLimited);
    expect(secondChange).toBeNull();
    expect(limiter.getPausedUntil()).toBe(NOW + 18_000);
  });

  it("reports a change when the reason of the pause changes", () => {
    const limiter = createLimiter();
    limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 17_000 }),
      NOW,
    );

    const change = limiter.registerResponse(
      createResponseAt(NOW + 1000, { outcome: ExchangeOutcomeEnum.Forbidden, httpStatus: 403 }),
      NOW + 1000,
    );

    expect(change).toMatchObject({
      reason: AddressPauseReasonEnum.Forbidden,
      pausedUntil: NOW + 301_000,
    });
  });

  it("takes the reason that gave the longest boundary when two rules fire together", () => {
    const limiter = createLimiter();

    const change = limiter.registerResponse(
      createResponseAt(NOW, {
        outcome: ExchangeOutcomeEnum.RateLimited,
        httpStatus: 429,
        retryAfterMs: 1000,
        usedWeight: 2100,
      }),
      NOW,
    );

    expect(change?.reason).toBe(AddressPauseReasonEnum.WeightThreshold);
    expect(limiter.getPausedUntil()).toBe(MINUTE_START + 61_000);
  });

  it("gives the resume change once when the boundary is reached", () => {
    const limiter = createLimiter();
    limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 17_000 }),
      NOW,
    );

    expect(limiter.takeResumeChange(NOW + 16_999)).toBeNull();
    expect(limiter.takeResumeChange(NOW + 17_000)).toEqual({
      sourceAddress: "10.0.0.1",
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: null,
      isResumed: true,
      detail: null,
    });
    expect(limiter.takeResumeChange(NOW + 17_001)).toBeNull();
    expect(limiter.getPausedUntil()).toBeNull();
    expect(limiter.isSendAllowed(NOW + 17_001)).toBe(true);
  });

  it("treats an expired but not yet lifted pause as lifted when the next response comes", () => {
    const limiter = createLimiter();
    const rateLimitedOverrides: Partial<ExchangeResponse<unknown>> = {
      outcome: ExchangeOutcomeEnum.RateLimited,
      httpStatus: 429,
      retryAfterMs: 1000,
    };
    limiter.registerResponse(createResponseAt(NOW, rateLimitedOverrides), NOW);

    const change = limiter.registerResponse(createResponseAt(NOW + 1500, rateLimitedOverrides), NOW + 1500);

    expect(change).toMatchObject({
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: NOW + 2500,
      isResumed: false,
    });
    expect(limiter.takeResumeChange(NOW + 1500)).toBeNull();
    expect(limiter.takeResumeChange(NOW + 2499)).toBeNull();
    expect(limiter.takeResumeChange(NOW + 2500)).toMatchObject({
      reason: AddressPauseReasonEnum.RateLimited,
      isResumed: true,
    });
    expect(limiter.takeResumeChange(NOW + 2501)).toBeNull();
  });

  it("returns the resume change from a late response that finds the pause expired", () => {
    const limiter = createLimiter();
    limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 1000 }),
      NOW,
    );

    const change = limiter.registerResponse(
      createResponseAt(NOW + 1500, { outcome: ExchangeOutcomeEnum.Ok }),
      NOW + 1500,
    );

    expect(change).toEqual({
      sourceAddress: "10.0.0.1",
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: null,
      isResumed: true,
      detail: null,
    });
    expect(limiter.getPausedUntil()).toBeNull();
  });

  it("returns the new pause instead of the resume when the late response starts one", () => {
    const limiter = createLimiter();
    const rateLimitedOverrides: Partial<ExchangeResponse<unknown>> = {
      outcome: ExchangeOutcomeEnum.RateLimited,
      httpStatus: 429,
      retryAfterMs: 1000,
    };
    limiter.registerResponse(createResponseAt(NOW, rateLimitedOverrides), NOW);

    const change = limiter.registerResponse(createResponseAt(NOW + 1500, rateLimitedOverrides), NOW + 1500);

    expect(change).toMatchObject({ isResumed: false, pausedUntil: NOW + 2500 });
  });

  it("returns no resume from a late response after the address is disabled", () => {
    const limiter = createLimiter();
    limiter.registerResponse(createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Banned, httpStatus: 418 }), NOW);

    const change = limiter.registerResponse(
      createResponseAt(NOW + 1500, { outcome: ExchangeOutcomeEnum.Ok }),
      NOW + 1500,
    );

    expect(change).toBeNull();
  });

  it("gives no second resume at the next send after a late response already reported it", () => {
    const limiter = createLimiter();
    limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 1000 }),
      NOW,
    );
    limiter.registerResponse(createResponseAt(NOW + 1500, { outcome: ExchangeOutcomeEnum.Ok }), NOW + 1500);

    expect(limiter.takeResumeChange(NOW + 1501)).toBeNull();
  });

  it("gives no resume change when there was no pause", () => {
    const limiter = createLimiter();

    expect(limiter.takeResumeChange(NOW)).toBeNull();
  });
});

describe("createAddressLimiter failure counter and other pauses", () => {
  const failedOverrides: Partial<ExchangeResponse<unknown>> = {
    outcome: ExchangeOutcomeEnum.Failed,
    httpStatus: null,
  };
  const pauseResponseOverridesList: Partial<ExchangeResponse<unknown>>[] = [
    { outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 1000 },
    { outcome: ExchangeOutcomeEnum.Forbidden, httpStatus: 403 },
    { outcome: ExchangeOutcomeEnum.Banned, httpStatus: 418, retryAfterMs: 1000 },
  ];

  it.each(pauseResponseOverridesList)("does not reset the failure counter on $httpStatus", (pauseResponseOverrides) => {
    const limiter = createLimiter();

    for (let i = 0; i < FAILURES_BEFORE_THE_LAST; i += 1) {
      limiter.registerResponse(createResponseAt(NOW, failedOverrides), NOW);
    }

    limiter.registerResponse(createResponseAt(NOW, pauseResponseOverrides), NOW);

    const resumeTime = limiter.getPausedUntil() ?? 0;

    limiter.takeResumeChange(resumeTime);

    const change = limiter.registerResponse(createResponseAt(resumeTime, failedOverrides), resumeTime);

    expect(change).toMatchObject({
      reason: AddressPauseReasonEnum.FailureBackoff,
      pausedUntil: resumeTime + 1000,
    });
  });

  it("counts the twentieth failure during a forbidden pause without shortening that pause", () => {
    const limiter = createLimiter();

    for (let i = 0; i < FAILURES_BEFORE_THE_LAST; i += 1) {
      limiter.registerResponse(createResponseAt(NOW, failedOverrides), NOW);
    }

    limiter.registerResponse(createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Forbidden, httpStatus: 403 }), NOW);

    const lastBeforeBackoffChange = limiter.registerResponse(createResponseAt(NOW + 1000, failedOverrides), NOW + 1000);

    expect(lastBeforeBackoffChange).toBeNull();
    expect(limiter.getPausedUntil()).toBe(NOW + 300_000);

    limiter.takeResumeChange(NOW + 300_000);

    const nextChange = limiter.registerResponse(createResponseAt(NOW + 300_000, failedOverrides), NOW + 300_000);

    expect(nextChange).toMatchObject({
      reason: AddressPauseReasonEnum.FailureBackoff,
      pausedUntil: NOW + 302_000,
    });
  });
});

describe("createAddressLimiter restorePause", () => {
  it("closes the address until the restored border and opens it at the border", () => {
    const limiter = createLimiter();

    limiter.restorePause(NOW + 60_000, AddressPauseReasonEnum.Banned);

    expect(limiter.getPausedUntil()).toBe(NOW + 60_000);
    expect(limiter.isSendAllowed(NOW)).toBe(false);
    expect(limiter.isSendAllowed(NOW + 59_999)).toBe(false);
    expect(limiter.isSendAllowed(NOW + 60_000)).toBe(true);
  });

  it("produces no event while the restored pause is still active", () => {
    const limiter = createLimiter();

    limiter.restorePause(NOW + 60_000, AddressPauseReasonEnum.Banned);

    expect(limiter.takeResumeChange(NOW)).toBeNull();
  });

  it("reports the resume once after the restored pause expired", () => {
    const limiter = createLimiter();

    limiter.restorePause(NOW + 60_000, AddressPauseReasonEnum.RateLimited);

    expect(limiter.takeResumeChange(NOW + 59_999)).toBeNull();
    expect(limiter.takeResumeChange(NOW + 60_000)).toEqual({
      sourceAddress: "10.0.0.1",
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: null,
      isResumed: true,
      detail: null,
    });
    expect(limiter.takeResumeChange(NOW + 60_001)).toBeNull();
    expect(limiter.getPausedUntil()).toBeNull();
  });

  it("does not shorten a longer active pause", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Forbidden, httpStatus: 403 }), NOW);
    limiter.restorePause(NOW + 1000, AddressPauseReasonEnum.Banned);

    expect(limiter.getPausedUntil()).toBe(NOW + 300_000);
    expect(limiter.takeResumeChange(NOW + 300_000)).toMatchObject({ reason: AddressPauseReasonEnum.Forbidden });
  });

  it("extends a shorter active pause and reports the resume with the restored reason", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Forbidden, httpStatus: 403 }), NOW);
    limiter.restorePause(NOW + 600_000, AddressPauseReasonEnum.Banned);

    expect(limiter.getPausedUntil()).toBe(NOW + 600_000);
    expect(limiter.isSendAllowed(NOW + 300_000)).toBe(false);
    expect(limiter.takeResumeChange(NOW + 600_000)).toMatchObject({ reason: AddressPauseReasonEnum.Banned });
  });

  it("leaves an address disabled until restart disabled", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Banned, httpStatus: 418 }), NOW);
    limiter.restorePause(NOW + 60_000, AddressPauseReasonEnum.Banned);

    expect(limiter.isDisabled()).toBe(true);
    expect(limiter.getPausedUntil()).toBeNull();
    expect(limiter.isSendAllowed(NOW + 60_000)).toBe(false);
    expect(limiter.takeResumeChange(NOW + 60_000)).toBeNull();
  });
});

describe("createAddressLimiter rejected responses", () => {
  const unknownRejectedList: Partial<ExchangeResponse<unknown>>[] = [
    { outcome: ExchangeOutcomeEnum.Rejected, httpStatus: 400, errorCode: -1102 },
    { outcome: ExchangeOutcomeEnum.Rejected, httpStatus: 400, errorCode: null },
  ];

  it.each(unknownRejectedList)("counts a rejected response with code $errorCode as a failure", (overrides) => {
    const limiter = createLimiter();

    for (let i = 0; i < FAILURES_BEFORE_THE_LAST; i += 1) {
      expect(limiter.registerResponse(createResponseAt(NOW, overrides), NOW)).toBeNull();
    }

    expect(limiter.getPausedUntil()).toBeNull();

    const change = limiter.registerResponse(createResponseAt(NOW, overrides), NOW);

    expect(change).toMatchObject({ reason: AddressPauseReasonEnum.FailureBackoff, pausedUntil: NOW + 1000 });
  });

  it("does not pause after many invalid symbol rejections in a row", () => {
    const limiter = createLimiter();
    const rejectedResponse = createResponseAt(NOW, {
      outcome: ExchangeOutcomeEnum.Rejected,
      httpStatus: 400,
      errorCode: INVALID_SYMBOL_ERROR_CODE,
    });

    for (let i = 0; i < FAILURE_COUNT_BEFORE_BACKOFF + 2; i += 1) {
      expect(limiter.registerResponse(rejectedResponse, NOW)).toBeNull();
    }

    expect(limiter.getPausedUntil()).toBeNull();
    expect(limiter.isSendAllowed(NOW)).toBe(true);
  });

  it("does not let an invalid symbol rejection hide a failure streak", () => {
    const limiter = createLimiter();

    for (let i = 0; i < FAILURES_BEFORE_THE_LAST; i += 1) {
      limiter.registerResponse(
        createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Rejected, httpStatus: 400, errorCode: -1102 }),
        NOW,
      );
    }

    limiter.registerResponse(
      createResponseAt(NOW, {
        outcome: ExchangeOutcomeEnum.Rejected,
        httpStatus: 400,
        errorCode: INVALID_SYMBOL_ERROR_CODE,
      }),
      NOW,
    );

    expect(limiter.getPausedUntil()).toBeNull();
  });
});

describe("createAddressLimiter getExchangePause", () => {
  const banned = (retryAfterMs: number | null): Partial<ExchangeResponse<unknown>> => ({
    outcome: ExchangeOutcomeEnum.Banned,
    httpStatus: 418,
    retryAfterMs,
  });

  it("is null before any exchange pause", () => {
    expect(createLimiter().getExchangePause(NOW)).toBeNull();
  });

  it("keeps the larger border after two 418 responses with 120 and 600 seconds", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, banned(120_000)), NOW);
    limiter.registerResponse(createResponseAt(NOW + 10, banned(600_000)), NOW + 10);

    expect(limiter.getExchangePause(NOW + 20)).toEqual({
      reason: AddressPauseReasonEnum.Banned,
      pausedUntil: NOW + 10 + 601_000,
    });
  });

  it("does not shorten the border with a later shorter pause", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, banned(600_000)), NOW);
    limiter.registerResponse(createResponseAt(NOW + 10, banned(120_000)), NOW + 10);

    expect(limiter.getExchangePause(NOW + 20)).toEqual({
      reason: AddressPauseReasonEnum.Banned,
      pausedUntil: NOW + 601_000,
    });
  });

  it("reports a 429 of ten seconds while a longer weight threshold pause is active", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, { usedWeight: THRESHOLD }), NOW);
    limiter.registerResponse(
      createResponseAt(NOW + 100, { outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 10_000 }),
      NOW + 100,
    );

    expect(limiter.getPausedUntil()).toBe(MINUTE_START + 61_000);
    expect(limiter.getExchangePause(NOW + 200)).toEqual({
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: NOW + 100 + 10_000,
    });
    expect(limiter.takeResumeChange(MINUTE_START + 61_000)).toMatchObject({
      reason: AddressPauseReasonEnum.WeightThreshold,
    });
  });

  it("becomes null when the border is not later than now", () => {
    const limiter = createLimiter();

    limiter.registerResponse(
      createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.RateLimited, httpStatus: 429, retryAfterMs: 10_000 }),
      NOW,
    );

    expect(limiter.getExchangePause(NOW + 9999)).not.toBeNull();
    expect(limiter.getExchangePause(NOW + 10_000)).toBeNull();
    expect(limiter.getExchangePause(NOW + 20_000)).toBeNull();
  });

  it("reports a forbidden pause", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, { outcome: ExchangeOutcomeEnum.Forbidden, httpStatus: 403 }), NOW);

    expect(limiter.getExchangePause(NOW)).toEqual({
      reason: AddressPauseReasonEnum.Forbidden,
      pausedUntil: NOW + 300_000,
    });
  });

  it("gives a null border for 418 without a period at any time", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, banned(null)), NOW);

    expect(limiter.getExchangePause(NOW)).toEqual({ reason: AddressPauseReasonEnum.Banned, pausedUntil: null });
    expect(limiter.getExchangePause(NOW + 10 ** 12)).toEqual({
      reason: AddressPauseReasonEnum.Banned,
      pausedUntil: null,
    });
  });

  it("gives a null border over an earlier finite pause", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, banned(600_000)), NOW);
    limiter.registerResponse(createResponseAt(NOW + 10, banned(null)), NOW + 10);

    expect(limiter.getExchangePause(NOW + 20)).toEqual({ reason: AddressPauseReasonEnum.Banned, pausedUntil: null });
  });

  it.each([AddressPauseReasonEnum.Banned, AddressPauseReasonEnum.RateLimited, AddressPauseReasonEnum.Forbidden])(
    "shows a restored %s pause",
    (reason) => {
      const limiter = createLimiter();

      limiter.restorePause(NOW + 60_000, reason);

      expect(limiter.getExchangePause(NOW)).toEqual({ reason, pausedUntil: NOW + 60_000 });
    },
  );

  it.each([AddressPauseReasonEnum.WeightThreshold, AddressPauseReasonEnum.FailureBackoff])(
    "does not show a restored %s pause",
    (reason) => {
      const limiter = createLimiter();

      limiter.restorePause(NOW + 60_000, reason);

      expect(limiter.getExchangePause(NOW)).toBeNull();
    },
  );

  it("shows a restored exchange pause even under a longer general pause", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, { usedWeight: THRESHOLD }), NOW);
    limiter.restorePause(NOW + 1000, AddressPauseReasonEnum.Banned);

    expect(limiter.getPausedUntil()).toBe(MINUTE_START + 61_000);
    expect(limiter.getExchangePause(NOW)).toEqual({
      reason: AddressPauseReasonEnum.Banned,
      pausedUntil: NOW + 1000,
    });
  });

  it("does not shorten the exchange border with a shorter restored pause", () => {
    const limiter = createLimiter();

    limiter.registerResponse(createResponseAt(NOW, banned(600_000)), NOW);
    limiter.restorePause(NOW + 1000, AddressPauseReasonEnum.RateLimited);

    expect(limiter.getExchangePause(NOW)).toEqual({
      reason: AddressPauseReasonEnum.Banned,
      pausedUntil: NOW + 601_000,
    });
  });
});
