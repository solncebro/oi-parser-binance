import type { Logger } from "pino";

import type {
  AddressStateChange,
  AlertSender,
  KlineWriteResult,
  RequestReport,
  SampleOutcome,
  SweepResultEnum,
} from "../shared/oiParser.types.js";
import type { PollPlan } from "../polling/pollPlan.types.js";
import type { DataLagVerdict } from "./dataLagMonitor.types.js";
import type { MinuteSummary, MinuteSummarySnapshot, SummaryContext } from "./minuteSummary.types.js";

interface SummaryContextProvider {
  (): SummaryContext;
}

interface MinuteSnapshotHandler {
  (snapshot: MinuteSummarySnapshot): void;
}

interface DiskFreePercentReader {
  (): Promise<number>;
}

interface ClockDriftMeasurement {
  driftMs: number;
  uncertaintyMs: number;
}

interface StartAnnouncement {
  usableAddressList: string[];
  missingAddressList: string[];
  symbolCount: number;
  pollPlan: PollPlan;
}

interface ActiveProblem {
  key: string;
  title: string;
  text: string;
  sinceMs: number;
}

interface ProblemEvent {
  atMs: number;
  kind: "raised" | "resolved";
  key: string;
  title: string;
  durationMs: number | null;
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
  onMinuteSnapshot?: MinuteSnapshotHandler;
}

interface HealthMonitor {
  start(): void;
  stop(): void;
  handleRequestFinished(report: RequestReport): void;
  handleSampleOutcome(outcome: SampleOutcome): void;
  handleWriteSucceeded(result: KlineWriteResult): void;
  handleWriteFailed(error: unknown): void;
  handleSweepResult(result: SweepResultEnum): void;
  handleSweepCarriedOver(count: number): void;
  handleSweepDuration(durationMs: number): void;
  handleSweepScheduleUnavailable(detail: string): void;
  handleSweepScheduleRestored(): void;
  handleAddressStateChanged(change: AddressStateChange): void;
  handleClockDrift(measurement: ClockDriftMeasurement): void;
  handleBufferOverflow(droppedCount: number): void;
  handleDatabaseNotReady(error: unknown): void;
  handleDatabaseReady(): void;
  handlePauseSaveFailed(sourceAddress: string, error: unknown): void;
  handlePauseSaved(sourceAddress: string): void;
  handleDataLag(verdict: DataLagVerdict): void;
  handleDataLagCheckFailed(error: unknown): void;
  handleDataLagCheckSucceeded(): void;
  handleFatalError(error: unknown): void;
  announceStarted(announcement: StartAnnouncement): void;
  getActiveProblemList(): ActiveProblem[];
  getRecentEventList(limit: number): ProblemEvent[];
}

export type {
  ActiveProblem,
  ClockDriftMeasurement,
  CreateHealthMonitorArgs,
  DiskFreePercentReader,
  HealthMonitor,
  MinuteSnapshotHandler,
  ProblemEvent,
  StartAnnouncement,
  SummaryContextProvider,
};
