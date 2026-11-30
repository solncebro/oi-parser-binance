import type { MinuteSummarySnapshot } from "../health/minuteSummary.types.js";
import type { SnapshotRing } from "./snapshotRing.types.js";

const SNAPSHOT_RING_CAPACITY = 60;

function createSnapshotRing(): SnapshotRing {
  const snapshotList: MinuteSummarySnapshot[] = [];

  function add(snapshot: MinuteSummarySnapshot): void {
    snapshotList.push(snapshot);

    if (snapshotList.length > SNAPSHOT_RING_CAPACITY) {
      snapshotList.shift();
    }
  }

  function getRecentList(count: number): MinuteSummarySnapshot[] {
    return count <= 0 ? [] : snapshotList.slice(-count);
  }

  return { add, getRecentList };
}

export { createSnapshotRing, SNAPSHOT_RING_CAPACITY };
