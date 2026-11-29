import type { Mock } from "vitest";

import type { AlertTransport, DrainableAlertSender } from "./alertSender.types.js";

interface TransportAttempt {
  atMs: number;
  text: string;
  isDelivered: boolean;
}

interface ScriptedTransport {
  transport: AlertTransport;
  sendText: Mock<(text: string) => Promise<void>>;
  attemptList: TransportAttempt[];
  setAvailable: (isAvailable: boolean) => void;
}

interface RunAlertStreamArgs {
  sender: DrainableAlertSender;
  key: string;
  baseIntervalMs: number;
  stepMs: number;
  fromMs: number;
  toMs: number;
  startedAt: number;
  buildText?: (offsetMs: number) => string;
}

interface AdvanceToArgs {
  targetMs: number;
  sender: DrainableAlertSender;
}

export type { AdvanceToArgs, RunAlertStreamArgs, ScriptedTransport, TransportAttempt };
