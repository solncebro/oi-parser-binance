import type { MinuteSummarySnapshot } from "../health/minuteSummary.types.js";

interface SnapshotRing {
  add(snapshot: MinuteSummarySnapshot): void;
  getRecentList(count: number): MinuteSummarySnapshot[];
}

export type { SnapshotRing };
