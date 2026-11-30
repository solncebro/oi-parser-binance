import type { Mock } from "vitest";

import type { DataLagVerdict, LatestRowTimes } from "./dataLagMonitor.types.js";

interface DataLagHarnessState {
  uptimeMs: number;
  symbolCount: number;
  latestRowTimes: LatestRowTimes | Error;
}

interface DataLagHarness {
  state: DataLagHarnessState;
  readLatestRowTimeList: Mock<() => Promise<LatestRowTimes>>;
  handleDataLag: Mock<(verdict: DataLagVerdict) => void>;
}

export type { DataLagHarness, DataLagHarnessState };
