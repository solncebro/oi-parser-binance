import type { Mock } from "vitest";

import type { Alert, AlertDecisionEnum, AlertDeliveredHandler, AlertSender } from "../shared/oiParser.types.js";

interface RecordingAlertSender extends AlertSender {
  sendAlert: Mock<(alert: Alert, onDelivered?: AlertDeliveredHandler) => AlertDecisionEnum>;
  resetKey: Mock<(key: string) => void>;
  setDeliveryDeferred(isDeferred: boolean): void;
  deliverPending(): void;
}

export type { RecordingAlertSender };
