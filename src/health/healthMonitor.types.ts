import type { Logger } from "pino";

import type {
  AddressStateChange,
  AlertSender,
  KlineWriteResult,
  RequestReport,
  SampleOutcome,
} from "../shared/oiParser.types.js";
import type { MinuteSummary, SummaryContext } from "./minuteSummary.types.js";

interface SummaryContextProvider {
  (): SummaryContext;
}

interface DiskFreePercentReader {
  (): Promise<number>;
}

interface StartAnnouncement {
  usableAddressList: string[];
  missingAddressList: string[];
  symbolCount: number;
}

interface CreateHealthMonitorArgs {
  summary: MinuteSummary;
  alertSender: AlertSender;
  logger: Logger;
  appVersion: string;
  heartbeatFilePath: string;
  getSummaryContext: SummaryContextProvider;
  readDiskFreePercent: DiskFreePercentReader;
  observationGapLimitMs: number;
}

interface HealthMonitor {
  start(): void;
  stop(): void;
  handleRequestFinished(report: RequestReport): void;
  handleSampleOutcome(outcome: SampleOutcome): void;
  handleWriteSucceeded(result: KlineWriteResult): void;
  handleWriteFailed(error: unknown): void;
  handleAddressStateChanged(change: AddressStateChange): void;
  handleClockDrift(driftMs: number): void;
  handleBufferOverflow(droppedCount: number): void;
  handleDatabaseNotReady(error: unknown): void;
  handlePauseSaveFailed(sourceAddress: string, error: unknown): void;
  handleFatalError(error: unknown): void;
  announceStarted(announcement: StartAnnouncement): void;
}

export type {
  CreateHealthMonitorArgs,
  DiskFreePercentReader,
  HealthMonitor,
  StartAnnouncement,
  SummaryContextProvider,
};
