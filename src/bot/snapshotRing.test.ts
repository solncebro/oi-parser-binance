import { describe, expect, it } from "vitest";

import { createSnapshotRing, SNAPSHOT_RING_CAPACITY } from "./snapshotRing.js";
import { createSnapshot } from "./snapshotRing.testHelper.js";

describe("snapshot ring", () => {
  it("keeps the last 60 snapshots", () => {
    const ring = createSnapshotRing();

    for (let index = 1; index <= 75; index += 1) {
      ring.add(createSnapshot({ count: index }));
    }

    const list = ring.getRecentList(1000);

    expect(SNAPSHOT_RING_CAPACITY).toBe(60);
    expect(list).toHaveLength(60);
    expect(list[0]?.request.count).toBe(16);
    expect(list[59]?.request.count).toBe(75);
  });

  it("returns the newest snapshots, oldest first", () => {
    const ring = createSnapshotRing();

    for (let index = 1; index <= 5; index += 1) {
      ring.add(createSnapshot({ count: index }));
    }

    expect(ring.getRecentList(3).map((snapshot) => snapshot.request.count)).toEqual([3, 4, 5]);
  });

  it("returns what it has when fewer snapshots were added", () => {
    const ring = createSnapshotRing();

    expect(ring.getRecentList(10)).toEqual([]);

    ring.add(createSnapshot({ count: 7 }));

    expect(ring.getRecentList(10).map((snapshot) => snapshot.request.count)).toEqual([7]);
  });

  it("returns nothing for a zero count", () => {
    const ring = createSnapshotRing();

    ring.add(createSnapshot({ count: 7 }));

    expect(ring.getRecentList(0)).toEqual([]);
  });
});
