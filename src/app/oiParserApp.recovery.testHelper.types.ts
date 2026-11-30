import type { Mock } from "vitest";

import type { LatestRowTimes } from "../health/dataLagMonitor.types.js";
import type { DataLagQuery } from "../health/dataLagQuery.types.js";

interface FakeDataLagQueryState {
  query: DataLagQuery;
  readLatestRowTimeList: Mock<() => Promise<LatestRowTimes>>;
  close: Mock<() => Promise<void>>;
  createdUrlList: string[];
  lagMs: number;
}

export type { FakeDataLagQueryState };
