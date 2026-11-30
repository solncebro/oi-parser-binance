import { describe, expect, it } from "vitest";

import { createSymbolQueue } from "./symbolQueue.js";
import type { SymbolQueue } from "./symbolQueue.types.js";

function takeList(queue: SymbolQueue, count: number): (string | null)[] {
  const takenList: (string | null)[] = [];

  for (let i = 0; i < count; i += 1) {
    takenList.push(queue.takeNext());
  }

  return takenList;
}

describe("createSymbolQueue", () => {
  it("gives null for an empty queue", () => {
    const queue = createSymbolQueue();

    expect(queue.takeNext()).toBeNull();
    expect(queue.getSize()).toBe(0);
  });

  it("walks a full circle in list order and repeats it", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT"]);

    expect(takeList(queue, 7)).toEqual(["AAAUSDT", "BBBUSDT", "CCCUSDT", "AAAUSDT", "BBBUSDT", "CCCUSDT", "AAAUSDT"]);
  });

  it("reports the difference between the old and the new list", () => {
    const queue = createSymbolQueue();

    expect(queue.replaceSymbolList(["AAAUSDT", "BBBUSDT"])).toEqual({
      addedSymbolList: ["AAAUSDT", "BBBUSDT"],
      removedSymbolList: [],
    });
    expect(queue.replaceSymbolList(["BBBUSDT", "CCCUSDT", "DDDUSDT"])).toEqual({
      addedSymbolList: ["CCCUSDT", "DDDUSDT"],
      removedSymbolList: ["AAAUSDT"],
    });
    expect(queue.replaceSymbolList(["BBBUSDT", "CCCUSDT", "DDDUSDT"])).toEqual({
      addedSymbolList: [],
      removedSymbolList: [],
    });
  });

  it("continues with the first symbol that followed the last taken one in the old order", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT"]);
    takeList(queue, 2);

    queue.replaceSymbolList(["ZZZUSDT", "AAAUSDT", "BBBUSDT", "YYYUSDT", "CCCUSDT"]);

    expect(takeList(queue, 3)).toEqual(["CCCUSDT", "ZZZUSDT", "AAAUSDT"]);
  });

  it("does not skip the symbol after a vanished last taken symbol", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT"]);
    takeList(queue, 2);

    queue.replaceSymbolList(["AAAUSDT", "CCCUSDT", "DDDUSDT"]);

    expect(takeList(queue, 4)).toEqual(["CCCUSDT", "DDDUSDT", "AAAUSDT", "CCCUSDT"]);
  });

  it("continues with the next remaining symbol when the last taken and the one after it vanished", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT"]);
    takeList(queue, 2);

    queue.replaceSymbolList(["AAAUSDT", "DDDUSDT", "EEEUSDT"]);

    expect(takeList(queue, 3)).toEqual(["DDDUSDT", "EEEUSDT", "AAAUSDT"]);
  });

  it("starts from the beginning of the new list when every symbol after the last taken vanished", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT"]);
    takeList(queue, 2);

    queue.replaceSymbolList(["XXXUSDT", "AAAUSDT", "BBBUSDT"]);

    expect(takeList(queue, 3)).toEqual(["XXXUSDT", "AAAUSDT", "BBBUSDT"]);
  });

  it("starts from the beginning of the new list when the last taken symbol was the last one", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT"]);
    takeList(queue, 2);

    queue.replaceSymbolList(["AAAUSDT", "CCCUSDT", "BBBUSDT"]);

    expect(takeList(queue, 2)).toEqual(["AAAUSDT", "CCCUSDT"]);
  });

  it("starts from the beginning when the new list is entirely different", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT"]);
    takeList(queue, 2);

    queue.replaceSymbolList(["XXXUSDT", "YYYUSDT"]);

    expect(takeList(queue, 3)).toEqual(["XXXUSDT", "YYYUSDT", "XXXUSDT"]);
  });

  it("starts from the beginning when the list becomes empty and non-empty again", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT"]);
    takeList(queue, 2);

    queue.replaceSymbolList([]);
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT"]);

    expect(takeList(queue, 2)).toEqual(["AAAUSDT", "BBBUSDT"]);
  });

  it("keeps the place over two replacements in a row", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT"]);
    takeList(queue, 2);

    queue.replaceSymbolList(["AAAUSDT", "CCCUSDT", "DDDUSDT"]);
    queue.replaceSymbolList(["AAAUSDT", "CCCUSDT", "DDDUSDT", "EEEUSDT"]);

    expect(takeList(queue, 2)).toEqual(["CCCUSDT", "DDDUSDT"]);
  });

  it("skips an excluded symbol and counts it out of the size", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT"]);
    queue.excludeUntilRefresh("BBBUSDT");

    expect(queue.getSize()).toBe(2);
    expect(takeList(queue, 4)).toEqual(["AAAUSDT", "CCCUSDT", "AAAUSDT", "CCCUSDT"]);
  });

  it("returns an excluded symbol after the list is replaced", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT"]);
    takeList(queue, 1);
    queue.excludeUntilRefresh("BBBUSDT");

    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT"]);

    expect(queue.getSize()).toBe(2);
    expect(takeList(queue, 2)).toEqual(["BBBUSDT", "AAAUSDT"]);
  });

  it("gives null when every symbol is excluded", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT"]);
    queue.excludeUntilRefresh("AAAUSDT");
    queue.excludeUntilRefresh("BBBUSDT");

    expect(queue.takeNext()).toBeNull();
    expect(queue.getSize()).toBe(0);
  });

  it("ignores excluding a symbol that is not in the list", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT"]);
    queue.excludeUntilRefresh("ZZZUSDT");

    expect(queue.getSize()).toBe(1);
  });

  it("gives null after the list is replaced by an empty list", () => {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT"]);
    takeList(queue, 1);

    expect(queue.replaceSymbolList([])).toEqual({
      addedSymbolList: [],
      removedSymbolList: ["AAAUSDT", "BBBUSDT"],
    });
    expect(queue.takeNext()).toBeNull();
  });
});

describe("createSymbolQueue retry", () => {
  function createFilledQueue(): SymbolQueue {
    const queue = createSymbolQueue();
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT"]);

    return queue;
  }

  it("gives a retry symbol as the next one", () => {
    const queue = createFilledQueue();
    takeList(queue, 2);

    queue.requestRetry("AAAUSDT");

    expect(queue.takeNext()).toBe("AAAUSDT");
  });

  it("gives several retry symbols in the order of requests", () => {
    const queue = createFilledQueue();
    takeList(queue, 3);

    queue.requestRetry("CCCUSDT");
    queue.requestRetry("AAAUSDT");
    queue.requestRetry("BBBUSDT");

    expect(takeList(queue, 3)).toEqual(["CCCUSDT", "AAAUSDT", "BBBUSDT"]);
  });

  it("continues the normal circle from the same place after the retries", () => {
    const queue = createFilledQueue();
    takeList(queue, 2);

    queue.requestRetry("AAAUSDT");
    queue.requestRetry("BBBUSDT");

    expect(takeList(queue, 6)).toEqual(["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT", "AAAUSDT", "BBBUSDT"]);
  });

  it("ignores a second retry of the same symbol before its normal turn", () => {
    const queue = createFilledQueue();
    takeList(queue, 2);

    queue.requestRetry("AAAUSDT");
    queue.requestRetry("AAAUSDT");

    expect(queue.takeNext()).toBe("AAAUSDT");

    queue.requestRetry("AAAUSDT");

    expect(takeList(queue, 3)).toEqual(["CCCUSDT", "DDDUSDT", "AAAUSDT"]);
  });

  it("allows a retry again after the symbol was given in its normal turn", () => {
    const queue = createFilledQueue();
    takeList(queue, 1);

    queue.requestRetry("AAAUSDT");

    expect(takeList(queue, 6)).toEqual(["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT", "AAAUSDT", "BBBUSDT"]);

    queue.requestRetry("AAAUSDT");

    expect(takeList(queue, 2)).toEqual(["AAAUSDT", "CCCUSDT"]);
  });

  it("skips a retry symbol that was excluded", () => {
    const queue = createFilledQueue();
    takeList(queue, 2);

    queue.requestRetry("AAAUSDT");
    queue.excludeUntilRefresh("AAAUSDT");

    expect(takeList(queue, 3)).toEqual(["CCCUSDT", "DDDUSDT", "BBBUSDT"]);
  });

  it("ignores a retry of a symbol that is not in the list", () => {
    const queue = createFilledQueue();
    takeList(queue, 2);

    queue.requestRetry("ZZZUSDT");

    expect(takeList(queue, 2)).toEqual(["CCCUSDT", "DDDUSDT"]);
  });

  it("skips a retry symbol that disappeared from the list", () => {
    const queue = createFilledQueue();
    takeList(queue, 2);

    queue.requestRetry("AAAUSDT");
    queue.replaceSymbolList(["BBBUSDT", "CCCUSDT", "DDDUSDT"]);

    expect(queue.takeNext()).toBe("CCCUSDT");
  });

  it("clears the retry queue and the retry marks when the list is replaced", () => {
    const queue = createFilledQueue();
    takeList(queue, 2);

    queue.requestRetry("AAAUSDT");
    queue.replaceSymbolList(["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT"]);

    expect(queue.takeNext()).toBe("CCCUSDT");

    queue.requestRetry("AAAUSDT");

    expect(queue.takeNext()).toBe("AAAUSDT");
  });

  it("gives null for an empty queue with a retry request", () => {
    const queue = createSymbolQueue();

    queue.requestRetry("AAAUSDT");

    expect(queue.takeNext()).toBeNull();
  });

  it("lists the symbols that are takeable in list order, without excluded ones", () => {
    const queue = createFilledQueue();

    expect(queue.getTakeableSymbolList()).toEqual(["AAAUSDT", "BBBUSDT", "CCCUSDT", "DDDUSDT"]);

    queue.excludeUntilRefresh("BBBUSDT");

    expect(queue.getTakeableSymbolList()).toEqual(["AAAUSDT", "CCCUSDT", "DDDUSDT"]);
    expect(queue.getTakeableSymbolList()).toHaveLength(queue.getSize());

    queue.replaceSymbolList(["DDDUSDT", "AAAUSDT"]);

    expect(queue.getTakeableSymbolList()).toEqual(["DDDUSDT", "AAAUSDT"]);
  });

  it("tells whether a symbol is in the list and not excluded", () => {
    const queue = createFilledQueue();

    expect(queue.isTakeable("AAAUSDT")).toBe(true);
    expect(queue.isTakeable("ZZZUSDT")).toBe(false);

    queue.excludeUntilRefresh("AAAUSDT");

    expect(queue.isTakeable("AAAUSDT")).toBe(false);

    queue.replaceSymbolList(["AAAUSDT"]);

    expect(queue.isTakeable("AAAUSDT")).toBe(true);
    expect(queue.isTakeable("BBBUSDT")).toBe(false);
  });
});
