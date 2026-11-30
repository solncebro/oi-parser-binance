import type { Mock } from "vitest";

import type { Alert, AlertDecisionEnum, AlertSender } from "../shared/oiParser.types.js";

interface RecordingAlertSender extends AlertSender {
  sendAlert: Mock<(alert: Alert) => AlertDecisionEnum>;
  resetKey: Mock<(key: string) => void>;
}

export type { RecordingAlertSender };
