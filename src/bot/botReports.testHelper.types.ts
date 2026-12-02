import type { Mock } from "vitest";

import type { MemoryLogger } from "../health/memoryLogger.testHelper.types.js";
import type { ActiveProblem, ProblemEvent, ProblemSource } from "./bot.types.js";
import type { BotDatabase, CoverageRows, ReadCoverageArgs } from "./botDatabase.types.js";
import type { BotReports } from "./botReports.types.js";
import type { SnapshotRing } from "./snapshotRing.types.js";

interface CreateBotReportsHarnessArgs {
  appStartedAtMs: number;
  pollingStartedAtMs: number;
}

interface FakeBotDatabase extends BotDatabase {
  readServerTimeMs: Mock<() => Promise<number>>;
  readCoverage: Mock<(args: ReadCoverageArgs) => Promise<CoverageRows>>;
  readLastTimeBySymbol: Mock<(fromMs: number) => Promise<Record<string, number>>>;
  close: Mock<() => Promise<void>>;
}

interface FakeProblemSource extends ProblemSource {
  activeProblemList: ActiveProblem[];
  eventList: ProblemEvent[];
  getActiveProblemList: Mock<() => ActiveProblem[]>;
  getRecentEventList: Mock<(limit: number) => ProblemEvent[]>;
}

interface BotReportsHarness {
  reports: BotReports;
  database: FakeBotDatabase;
  snapshotRing: SnapshotRing;
  problemSource: FakeProblemSource;
  memoryLogger: MemoryLogger;
}

export type { BotReportsHarness, CreateBotReportsHarnessArgs, FakeBotDatabase, FakeProblemSource };
