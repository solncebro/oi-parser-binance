import { vi } from "vitest";

import type {
  AdvanceToArgs,
  RunAlertStreamArgs,
  ScriptedTransport,
  TransportAttempt,
} from "./alertSender.rules.testHelper.types.js";

function createScriptedTransport(): ScriptedTransport {
  const attemptList: TransportAttempt[] = [];
  let isTransportAvailable = true;
  const sendText = vi.fn<(text: string) => Promise<void>>((text) => {
    attemptList.push({ atMs: Date.now(), text, isDelivered: isTransportAvailable });

    return isTransportAvailable ? Promise.resolve() : Promise.reject(new Error("telegram unavailable"));
  });

  function setAvailable(isAvailable: boolean): void {
    isTransportAvailable = isAvailable;
  }

  return { transport: { sendText }, sendText, attemptList, setAvailable };
}

async function advanceTo(args: AdvanceToArgs): Promise<void> {
  const deltaMs = args.targetMs - Date.now();

  if (deltaMs > 0) {
    await vi.advanceTimersByTimeAsync(deltaMs);
  }

  await args.sender.drain();
}

async function runAlertStream(args: RunAlertStreamArgs): Promise<void> {
  const { sender, key, baseIntervalMs, stepMs, fromMs, toMs, startedAt, buildText } = args;

  for (let offsetMs = fromMs; offsetMs <= toMs; offsetMs += stepMs) {
    await advanceTo({ targetMs: startedAt + offsetMs, sender });
    sender.sendAlert({
      key,
      text: buildText === undefined ? "x" : buildText(offsetMs),
      minRepeatIntervalMs: baseIntervalMs,
    });
    await sender.drain();
  }
}

function listDeliveredOffsetList(attemptList: TransportAttempt[], startedAt: number): number[] {
  return attemptList.filter((attempt) => attempt.isDelivered).map((attempt) => attempt.atMs - startedAt);
}

function listFailedOffsetList(attemptList: TransportAttempt[], startedAt: number): number[] {
  return attemptList.filter((attempt) => !attempt.isDelivered).map((attempt) => attempt.atMs - startedAt);
}

export { advanceTo, createScriptedTransport, listDeliveredOffsetList, listFailedOffsetList, runAlertStream };
