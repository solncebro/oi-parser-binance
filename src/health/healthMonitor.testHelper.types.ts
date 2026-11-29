import type { AlertSender } from "../shared/oiParser.types.js";
import type { DiskFreePercentReader, SummaryContextProvider } from "./healthMonitor.types.js";

interface CreateMonitorOverrides {
  getSummaryContext?: SummaryContextProvider;
  readDiskFreePercent?: DiskFreePercentReader;
  observationGapLimitMs?: number;
  alertSender?: AlertSender;
}

export type { CreateMonitorOverrides };
