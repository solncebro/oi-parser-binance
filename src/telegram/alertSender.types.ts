import type { Logger } from "pino";

import type { Alert, AlertDeliveredHandler, AlertSender } from "../shared/oiParser.types.js";

interface AlertTransport {
  sendText(text: string, chatIdList?: string[]): Promise<void>;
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
  chatIdList: string[] | null;
  isDelivered: boolean;
  generation: number;
  onDelivered: AlertDeliveredHandler | null;
}

interface ChatFailure {
  failedChatIdList: string[] | null;
  deliveredChatCount: number;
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
  onDelivered: AlertDeliveredHandler | null;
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
  ChatFailure,
  CreateAlertSenderArgs,
  DeliverArgs,
  DrainableAlertSender,
  PendingRetry,
};
