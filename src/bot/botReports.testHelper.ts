import { vi } from "vitest";

import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { createBotReports } from "./botReports.js";
import type {
  BotReportsHarness,
  CreateBotReportsHarnessArgs,
  FakeBotDatabase,
  FakeProblemSource,
} from "./botReports.testHelper.types.js";
import { createSnapshotRing } from "./snapshotRing.js";

const SOURCE_ADDRESS = "203.0.113.10";
const SYMBOL_LIST = ["AAAUSDT", "BBBUSDT", "BTCUSDT"];

function createFakeProblemSource(): FakeProblemSource {
  const activeProblemList: FakeProblemSource["activeProblemList"] = [];
  const eventList: FakeProblemSource["eventList"] = [];

  return {
    activeProblemList,
    eventList,
    getActiveProblemList: vi.fn(() => activeProblemList),
    getRecentEventList: vi.fn(() => eventList),
  };
}

function createFakeDatabase(): FakeBotDatabase {
  return {
    readServerTimeMs: vi.fn(() => Promise.resolve(0)),
    readCoverage: vi.fn(() => Promise.resolve({ minuteCountBySymbol: {}, lastMinuteSymbolCount: 0 })),
    readLastTimeBySymbol: vi.fn(() => Promise.resolve({})),
    close: vi.fn(() => Promise.resolve()),
  };
}

function createBotReportsHarness(args: CreateBotReportsHarnessArgs): BotReportsHarness {
  const database = createFakeDatabase();
  const snapshotRing = createSnapshotRing();
  const problemSource = createFakeProblemSource();
  const memoryLogger = createMemoryLogger();
  const reports = createBotReports({
    appStartedAtMs: args.appStartedAtMs,
    pollingStartedAtMs: args.pollingStartedAtMs,
    appVersion: "0123456789abcdef",
    sourceAddressList: [SOURCE_ADDRESS],
    database,
    snapshotRing,
    problemSource,
    readSymbolList: () => SYMBOL_LIST,
    logger: memoryLogger.logger,
  });

  return {
    reports,
    database,
    snapshotRing,
    problemSource,
    memoryLogger,
  };
}

export { createBotReportsHarness };
