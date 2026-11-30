import { vi } from "vitest";

import { AlertDecisionEnum } from "../shared/oiParser.types.js";
import type { Alert } from "../shared/oiParser.types.js";
import type { RecordingAlertSender } from "./problemTracker.testHelper.types.js";

function createRecordingAlertSender(): RecordingAlertSender {
  return {
    sendAlert: vi.fn<(alert: Alert) => AlertDecisionEnum>(() => AlertDecisionEnum.Sent),
    resetKey: vi.fn<(key: string) => void>(),
  };
}

export { createRecordingAlertSender };
