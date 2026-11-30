import type { AlertSender } from "../shared/oiParser.types.js";
import type { DiskFreePercentReader, MinuteSnapshotHandler, SummaryContextProvider } from "./healthMonitor.types.js";

interface CreateMonitorOverrides {
  getSummaryContext?: SummaryContextProvider;
  readDiskFreePercent?: DiskFreePercentReader;
  observationGapLimitMs?: number;
  alertSender?: AlertSender;
  onMinuteSnapshot?: MinuteSnapshotHandler;
}

export type { CreateMonitorOverrides };
