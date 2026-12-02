import { vi } from "vitest";

import { AlertDecisionEnum } from "../shared/oiParser.types.js";
import type { Alert, AlertDeliveredHandler } from "../shared/oiParser.types.js";
import type { RecordingAlertSender } from "./problemTracker.testHelper.types.js";

function createRecordingAlertSender(): RecordingAlertSender {
  let pendingDeliveryList: AlertDeliveredHandler[] = [];
  let isDeliveryDeferred = false;

  return {
    sendAlert: vi.fn<(alert: Alert, onDelivered?: AlertDeliveredHandler) => AlertDecisionEnum>(
      (_alert, onDelivered) => {
        if (onDelivered === undefined) {
          return AlertDecisionEnum.Sent;
        }

        if (isDeliveryDeferred) {
          pendingDeliveryList.push(onDelivered);

          return AlertDecisionEnum.Sent;
        }

        onDelivered();

        return AlertDecisionEnum.Sent;
      },
    ),
    resetKey: vi.fn<(key: string) => void>(),
    setDeliveryDeferred: (isDeferred) => {
      isDeliveryDeferred = isDeferred;
    },
    deliverPending: () => {
      const handlerList = pendingDeliveryList;

      pendingDeliveryList = [];

      for (const handler of handlerList) {
        handler();
      }
    },
  };
}

export { createRecordingAlertSender };
