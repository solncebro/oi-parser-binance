import type { Mock } from "vitest";

import type { BotDatabase } from "../bot/botDatabase.types.js";
import type { CoverageRows, ReadCoverageArgs } from "../bot/botDatabase.types.js";

interface CreateCommandsHarnessArgs {
  isTelegramConfigured: boolean;
  isAlertSentByTelegramBot?: boolean;
}

interface FakeBotDatabaseState {
  database: BotDatabase;
  readServerTimeMs: Mock<() => Promise<number>>;
  readCoverage: Mock<(args: ReadCoverageArgs) => Promise<CoverageRows>>;
  close: Mock<() => Promise<void>>;
  createdUrlList: string[];
}

export type { CreateCommandsHarnessArgs, FakeBotDatabaseState };
