import type { Logger } from "pino";

import type { Alert, AlertSender } from "../shared/oiParser.types.js";

interface AlertTransport {
  sendText(text: string): Promise<void>;
}

interface CreateAlertSenderArgs {
  transport: AlertTransport | null;
  logger: Logger;
}

interface DrainableAlertSender extends AlertSender {
  drain(): Promise<void>;
}

interface PendingRetry {
  text: string;
  firstArrivalAt: number;
  attemptCount: number;
  lastAttemptAt: number;
}

interface AlertKeyState {
  lastSuccessAt: number | null;
  successCount: number;
  lastArrivalAt: number | null;
  inFlightCount: number;
  generation: number;
}

interface DeliverArgs {
  alert: Alert;
  firstArrivalAt: number;
  generation: number;
}

interface BuildMessageTextArgs {
  text: string;
  firstArrivalAt: number;
  sentAt: number;
}

export type {
  AlertKeyState,
  AlertTransport,
  BuildMessageTextArgs,
  CreateAlertSenderArgs,
  DeliverArgs,
  DrainableAlertSender,
  PendingRetry,
};
