import type { Mock } from "vitest";

import type { Alert, AlertSender } from "../shared/oiParser.types.js";
import type { DrainableAlertSender } from "../telegram/alertSender.types.js";
import type { ScriptedTransport } from "../telegram/alertSender.rules.testHelper.types.js";
import type { DiskFreePercentReader, HealthMonitor } from "./healthMonitor.types.js";

interface RecoveryHarnessArgs {
  heartbeatFilePath: string;
  alertSender?: AlertSender;
}

interface RecoveryHarness {
  monitor: HealthMonitor;
  alertList: Alert[];
  resetKeyList: string[];
  readDiskFreePercent: Mock<DiskFreePercentReader>;
  setPollGapP99Ms(value: number | null): void;
}

interface RealMonitor {
  monitor: HealthMonitor;
  sender: DrainableAlertSender;
  scripted: ScriptedTransport;
}

export type { RealMonitor, RecoveryHarness, RecoveryHarnessArgs };
