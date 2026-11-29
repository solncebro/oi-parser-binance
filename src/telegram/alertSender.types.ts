import type { Logger } from "pino";

import type { TelegramConfig } from "../config/env.types.js";
import type { Alert, AlertSender } from "../shared/oiParser.types.js";

interface AlertTransport {
  sendText(text: string): Promise<void>;
}

interface CreateAlertSenderArgs {
  telegram: TelegramConfig | null;
  logger: Logger;
  transport?: AlertTransport;
}

interface DrainableAlertSender extends AlertSender {
  drain(): Promise<void>;
}

interface CreateTelegramTransportArgs {
  telegram: TelegramConfig;
  logger: Logger;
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
}

interface DeliverArgs {
  alert: Alert;
  firstArrivalAt: number;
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
  CreateTelegramTransportArgs,
  DeliverArgs,
  DrainableAlertSender,
  PendingRetry,
};
