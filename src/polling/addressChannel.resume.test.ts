import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRecoveryHarness } from "../health/healthMonitor.recovery.testHelper.js";
import type { RecoveryHarness } from "../health/healthMonitor.recovery.testHelper.types.js";
import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type {
  AddressChannelEvents,
  AddressStateChange,
  ExchangeResponse,
  OpenInterestReading,
} from "../shared/oiParser.types.js";
import { createAddressChannel } from "./addressChannel.js";
import { createAddressLimiter } from "./addressLimiter.js";
import {
  createExchangeResponse,
  createFakeBinanceClient,
  createOpenInterestOkResponse,
} from "./fakeBinanceClient.testHelper.js";

const START_TIME = 1_800_000_000_000;
const FAILURE_COUNT_BEFORE_BACKOFF = 20;
const BACKOFF_MS = 1000;
const LATE_ANSWER_DELAY_MS = 1500;

describe("address channel resume", () => {
  let harness: RecoveryHarness;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(START_TIME);
    harness = createRecoveryHarness({ heartbeatFilePath: path.join(tmpdir(), "oi-resume-heartbeat") });
  });

  afterEach(() => {
    harness.monitor.stop();
    vi.useRealTimers();
  });

  it("closes the address pause problem when a late answer arrives after the pause has expired", async () => {
    const client = createFakeBinanceClient();
    const limiter = createAddressLimiter({ sourceAddress: client.sourceAddress, weightPauseThreshold: 2000 });
    const events: AddressChannelEvents = {
      onRequestFinished: () => undefined,
      onAddressStateChanged: (change: AddressStateChange) => {
        harness.monitor.handleAddressStateChanged(change);
      },
    };
    const channel = createAddressChannel({ client, limiter, events, maxInFlightCount: 64 });
    let resolveLateAnswer: (response: ExchangeResponse<OpenInterestReading>) => void = () => undefined;
    client.enqueueReply(
      () =>
        new Promise((resolve) => {
          resolveLateAnswer = resolve;
        }),
    );
    const lateRequest = channel.send((fakeClient) => fakeClient.fetchOpenInterest("AAAUSDT"));

    for (let index = 0; index < FAILURE_COUNT_BEFORE_BACKOFF; index += 1) {
      client.enqueueResponse(createExchangeResponse({ outcome: ExchangeOutcomeEnum.Failed, httpStatus: null }));
      await channel.send((fakeClient) => fakeClient.fetchOpenInterest("BBBUSDT"));
    }

    expect(channel.getPausedUntil()).toBe(START_TIME + BACKOFF_MS);
    expect(harness.monitor.getActiveProblemList()).toHaveLength(1);

    vi.setSystemTime(START_TIME + LATE_ANSWER_DELAY_MS);
    resolveLateAnswer(createOpenInterestOkResponse("AAAUSDT"));
    await lateRequest;

    expect(harness.monitor.getActiveProblemList()).toEqual([]);
    expect(harness.monitor.getRecentEventList(10).map((event) => event.kind)).toContain("resolved");
  });
});
