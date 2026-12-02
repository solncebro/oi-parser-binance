import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AddressPauseReasonEnum, ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { AddressStateChange } from "../shared/oiParser.types.js";
import { createAddressChannel } from "./addressChannel.js";
import { createAddressLimiter } from "./addressLimiter.js";
import type { AddressLimiter } from "./addressLimiter.types.js";
import {
  createExchangeResponse,
  createFakeBinanceClient,
  createOpenInterestOkResponse,
  createRecordedChannelEvents,
} from "./fakeBinanceClient.testHelper.js";

const START_TIME = 1_800_000_000_000;

function createRealLimiter(): AddressLimiter {
  return createAddressLimiter({ sourceAddress: "10.0.0.1", weightPauseThreshold: 2000 });
}

describe("createAddressChannel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START_TIME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exposes the source address of the client", () => {
    const client = createFakeBinanceClient({ sourceAddress: "10.0.0.7" });
    const channel = createAddressChannel({
      client,
      limiter: createRealLimiter(),
      events: createRecordedChannelEvents(),
      maxInFlightCount: 4,
    });

    expect(channel.sourceAddress).toBe("10.0.0.7");
  });

  it("goes through the steps in the written order", async () => {
    const callList: string[] = [];
    const client = createFakeBinanceClient();
    const stateChange: AddressStateChange = {
      sourceAddress: "10.0.0.1",
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: START_TIME + 1000,
      isResumed: false,
      detail: null,
    };
    const resumeChange: AddressStateChange = { ...stateChange, isResumed: true, pausedUntil: null };
    const limiter: AddressLimiter = {
      isSendAllowed(): boolean {
        callList.push("limiter.isSendAllowed");

        return true;
      },
      registerResponse(): AddressStateChange {
        callList.push("limiter.registerResponse");

        return stateChange;
      },
      takeResumeChange(): AddressStateChange {
        callList.push("limiter.takeResumeChange");

        return resumeChange;
      },
      restorePause: () => undefined,
      getExchangePause: () => null,
      getPausedUntil: () => null,
      isDisabled: () => false,
    };
    client.enqueueReply((symbol) => {
      callList.push("client.fetchOpenInterest");

      return Promise.resolve(createOpenInterestOkResponse(symbol));
    });
    const channel = createAddressChannel({
      client,
      limiter,
      maxInFlightCount: 4,
      events: {
        onRequestFinished(): void {
          callList.push("events.onRequestFinished");
        },
        onAddressStateChanged(change: AddressStateChange): void {
          callList.push(change.isResumed ? "events.resumed" : "events.paused");
        },
      },
    });

    await channel.send((fakeClient) => fakeClient.fetchOpenInterest("AAAUSDT"));

    expect(callList).toEqual([
      "limiter.takeResumeChange",
      "events.resumed",
      "limiter.isSendAllowed",
      "client.fetchOpenInterest",
      "limiter.registerResponse",
      "events.onRequestFinished",
      "events.paused",
    ]);
  });

  it("returns the response of the client", async () => {
    const client = createFakeBinanceClient();
    const response = createOpenInterestOkResponse("AAAUSDT", 123);
    client.enqueueResponse(response);
    const channel = createAddressChannel({
      client,
      limiter: createRealLimiter(),
      events: createRecordedChannelEvents(),
      maxInFlightCount: 4,
    });

    const result = await channel.send((fakeClient) => fakeClient.fetchOpenInterest("AAAUSDT"));

    expect(result).toBe(response);
    expect(client.requestedSymbolList).toEqual(["AAAUSDT"]);
  });

  it("returns null without calling the client while the address is paused", async () => {
    const client = createFakeBinanceClient();
    const events = createRecordedChannelEvents();
    client.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.RateLimited,
        httpStatus: 429,
        retryAfterMs: 17_000,
      }),
    );
    const channel = createAddressChannel({
      client,
      limiter: createRealLimiter(),
      events,
      maxInFlightCount: 4,
    });
    await channel.send((fakeClient) => fakeClient.fetchOpenInterest("AAAUSDT"));

    const result = await channel.send((fakeClient) => fakeClient.fetchOpenInterest("BBBUSDT"));

    expect(result).toBeNull();
    expect(channel.isSendAllowed()).toBe(false);
    expect(client.requestedSymbolList).toEqual(["AAAUSDT"]);
    expect(events.requestReportList).toHaveLength(1);
  });

  it("returns null without calling the client when the in-flight count is full", async () => {
    const client = createFakeBinanceClient();
    client.hangAll();
    const channel = createAddressChannel({
      client,
      limiter: createRealLimiter(),
      events: createRecordedChannelEvents(),
      maxInFlightCount: 2,
    });
    const firstPromise = channel.send((fakeClient) => fakeClient.fetchOpenInterest("AAAUSDT"));
    const secondPromise = channel.send((fakeClient) => fakeClient.fetchOpenInterest("BBBUSDT"));

    expect(channel.isSendAllowed()).toBe(false);

    const thirdResult = await channel.send((fakeClient) => fakeClient.fetchOpenInterest("CCCUSDT"));

    expect(thirdResult).toBeNull();
    expect(client.requestedSymbolList).toEqual(["AAAUSDT", "BBBUSDT"]);

    client.releaseAll();
    await Promise.all([firstPromise, secondPromise]);

    expect(channel.isSendAllowed()).toBe(true);
  });

  it("turns an exception of the request into a failed response and frees the slot", async () => {
    const client = createFakeBinanceClient();
    const events = createRecordedChannelEvents();
    client.enqueueThrow(new Error("socket hang up"));
    const channel = createAddressChannel({
      client,
      limiter: createRealLimiter(),
      events,
      maxInFlightCount: 1,
    });

    const response = await channel.send((fakeClient) => fakeClient.fetchOpenInterest("AAAUSDT"));

    expect(response).toMatchObject({
      outcome: ExchangeOutcomeEnum.Failed,
      httpStatus: null,
      errorText: "socket hang up",
      sentAt: START_TIME,
      receivedAt: START_TIME,
    });
    expect(channel.isSendAllowed()).toBe(true);
    expect(events.requestReportList).toEqual([
      {
        sourceAddress: "10.0.0.1",
        outcome: ExchangeOutcomeEnum.Failed,
        httpStatus: null,
        usedWeight: null,
        durationMs: 0,
      },
    ]);
  });

  it("reports the request with the fields of the response", async () => {
    const client = createFakeBinanceClient({ sourceAddress: "10.0.0.9" });
    const events = createRecordedChannelEvents();
    client.enqueueResponse({
      ...createOpenInterestOkResponse("AAAUSDT"),
      usedWeight: 12,
      sentAt: START_TIME - 250,
      receivedAt: START_TIME,
    });
    const channel = createAddressChannel({
      client,
      limiter: createRealLimiter(),
      events,
      maxInFlightCount: 4,
    });

    await channel.send((fakeClient) => fakeClient.fetchOpenInterest("AAAUSDT"));

    expect(events.requestReportList).toEqual([
      {
        sourceAddress: "10.0.0.9",
        outcome: ExchangeOutcomeEnum.Ok,
        httpStatus: 200,
        usedWeight: 12,
        durationMs: 250,
      },
    ]);
    expect(events.stateChangeList).toEqual([]);
  });

  it("reports the start of a pause and then the resume before the next send", async () => {
    const client = createFakeBinanceClient();
    const events = createRecordedChannelEvents();
    client.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.RateLimited,
        httpStatus: 429,
        retryAfterMs: 1000,
      }),
    );
    const channel = createAddressChannel({
      client,
      limiter: createRealLimiter(),
      events,
      maxInFlightCount: 4,
    });
    await channel.send((fakeClient) => fakeClient.fetchOpenInterest("AAAUSDT"));

    expect(events.stateChangeList).toHaveLength(1);
    expect(events.stateChangeList[0]).toMatchObject({
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: START_TIME + 1000,
      isResumed: false,
    });

    vi.setSystemTime(START_TIME + 1000);
    await channel.send((fakeClient) => fakeClient.fetchOpenInterest("BBBUSDT"));

    expect(events.stateChangeList).toHaveLength(2);
    expect(events.stateChangeList[1]).toMatchObject({
      reason: AddressPauseReasonEnum.RateLimited,
      pausedUntil: null,
      isResumed: true,
    });
    expect(client.requestedSymbolList).toEqual(["AAAUSDT", "BBBUSDT"]);
  });

  it("keeps sending when an event handler throws", async () => {
    const client = createFakeBinanceClient();
    client.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.Forbidden,
        httpStatus: 403,
      }),
    );
    const channel = createAddressChannel({
      client,
      limiter: createRealLimiter(),
      maxInFlightCount: 4,
      events: {
        onRequestFinished(): void {
          throw new Error("handler broke");
        },
        onAddressStateChanged(): void {
          throw new Error("handler broke");
        },
      },
    });

    const response = await channel.send((fakeClient) => fakeClient.fetchOpenInterest("AAAUSDT"));

    expect(response?.outcome).toBe(ExchangeOutcomeEnum.Forbidden);
    expect(channel.isSendAllowed()).toBe(false);
  });

  it("returns the end of an active pause and null for an expired one", async () => {
    const client = createFakeBinanceClient();
    client.enqueueResponse(
      createExchangeResponse({
        outcome: ExchangeOutcomeEnum.RateLimited,
        httpStatus: 429,
        retryAfterMs: 5000,
        sentAt: START_TIME,
        receivedAt: START_TIME,
      }),
    );
    const channel = createAddressChannel({
      client,
      limiter: createRealLimiter(),
      events: createRecordedChannelEvents(),
      maxInFlightCount: 4,
    });

    expect(channel.getPausedUntil()).toBeNull();

    await channel.send((fakeClient) => fakeClient.fetchOpenInterest("AAAUSDT"));

    expect(channel.getPausedUntil()).toBe(START_TIME + 5000);

    vi.setSystemTime(START_TIME + 5000);

    expect(channel.getPausedUntil()).toBeNull();
  });
});
