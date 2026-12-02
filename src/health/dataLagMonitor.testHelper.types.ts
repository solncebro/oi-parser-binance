import type { Mock } from "vitest";

import type { DataLagVerdict, LatestRowTimes } from "./dataLagMonitor.types.js";

interface DataLagHarnessState {
  uptimeMs: number;
  symbolList: string[];
  latestRowTimes: LatestRowTimes | Error;
}

interface DataLagHarness {
  state: DataLagHarnessState;
  readLatestRowTimeList: Mock<() => Promise<LatestRowTimes>>;
  handleDataLag: Mock<(verdict: DataLagVerdict) => void>;
  handleDataLagCheckFailed: Mock<(error: unknown) => void>;
  handleDataLagCheckSucceeded: Mock<() => void>;
}

export type { DataLagHarness, DataLagHarnessState };
