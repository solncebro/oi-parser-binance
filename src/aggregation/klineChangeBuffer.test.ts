import { describe, expect, it, vi } from "vitest";
import type { MinuteKlineChange } from "../shared/oiParser.types.js";
import { createKlineChangeBuffer } from "./klineChangeBuffer.js";

const MINUTE_MS = 60_000;
const BASE_TIME = Date.UTC(2026, 10, 28, 12, 0, 0);

function createChange(symbol: string, minuteIndex: number, overrides: Partial<MinuteKlineChange>): MinuteKlineChange {
  return {
    symbol,
    time: BASE_TIME + minuteIndex * MINUTE_MS,
    open: 100,
    high: 100,
    low: 100,
    close: 100,
    isCreationAllowed: false,
    ...overrides,
  };
}

function createBuffer(maxPendingCount: number) {
  const onOverflow = vi.fn();
  const buffer = createKlineChangeBuffer({ maxPendingCount, onOverflow });

  return { buffer, onOverflow };
}

describe("createKlineChangeBuffer", () => {
  it("merges two states of the same kline into one", () => {
    const { buffer } = createBuffer(100);

    buffer.addChangeList([createChange("AAAUSDT", 0, { open: 100, high: 110, low: 95, close: 105 })]);
    buffer.addChangeList([createChange("AAAUSDT", 0, { open: 100, high: 120, low: 98, close: 115 })]);

    expect(buffer.getPendingCount()).toBe(1);
    expect(buffer.takeAll()).toEqual([createChange("AAAUSDT", 0, { open: 100, high: 120, low: 95, close: 115 })]);
  });

  it("keeps the earlier open and the creation right when the later state differs", () => {
    const { buffer } = createBuffer(100);

    buffer.addChangeList([
      createChange("AAAUSDT", 0, { open: 100, high: 100, low: 100, close: 100, isCreationAllowed: true }),
    ]);
    buffer.addChangeList([
      createChange("AAAUSDT", 0, { open: 130, high: 140, low: 90, close: 135, isCreationAllowed: false }),
    ]);

    expect(buffer.takeAll()).toEqual([
      createChange("AAAUSDT", 0, { open: 100, high: 140, low: 90, close: 135, isCreationAllowed: true }),
    ]);
  });

  it("takes everything ordered by time then symbol, clears, and returns empty on repeat", () => {
    const { buffer } = createBuffer(100);

    buffer.addChangeList([
      createChange("BBBUSDT", 1, {}),
      createChange("BBBUSDT", 0, {}),
      createChange("AAAUSDT", 1, {}),
      createChange("AAAUSDT", 0, {}),
    ]);

    const taken = buffer.takeAll();

    expect(taken.map((change) => `${change.symbol}@${String((change.time - BASE_TIME) / MINUTE_MS)}`)).toEqual([
      "AAAUSDT@0",
      "BBBUSDT@0",
      "AAAUSDT@1",
      "BBBUSDT@1",
    ]);
    expect(buffer.getPendingCount()).toBe(0);
    expect(buffer.takeAll()).toEqual([]);
  });

  it("restores a failed batch into an empty buffer", () => {
    const { buffer } = createBuffer(100);
    const failedBatch = [createChange("AAAUSDT", 0, { isCreationAllowed: true }), createChange("AAAUSDT", 1, {})];

    buffer.restoreChangeList(failedBatch);

    expect(buffer.getPendingCount()).toBe(2);
    expect(buffer.takeAll()).toEqual(failedBatch);
  });

  it("restores a failed batch as the earlier state when a later state is pending", () => {
    const { buffer } = createBuffer(100);

    buffer.addChangeList([createChange("AAAUSDT", 0, { open: 130, high: 140, low: 120, close: 135 })]);
    buffer.restoreChangeList([createChange("AAAUSDT", 0, { open: 100, high: 125, low: 90, close: 110 })]);

    expect(buffer.takeAll()).toEqual([createChange("AAAUSDT", 0, { open: 100, high: 140, low: 90, close: 135 })]);
  });

  it("drops the oldest changes down to the keep share on overflow and reports once", () => {
    const { buffer, onOverflow } = createBuffer(100);
    const changeList = Array.from({ length: 101 }, (_, minuteIndex) => createChange("AAAUSDT", minuteIndex, {}));

    buffer.addChangeList(changeList.slice(0, 100));

    expect(onOverflow).not.toHaveBeenCalled();

    buffer.addChangeList(changeList.slice(100));

    expect(onOverflow).toHaveBeenCalledTimes(1);
    expect(onOverflow).toHaveBeenCalledWith(11);
    expect(buffer.getPendingCount()).toBe(90);

    const extraChangeList = Array.from({ length: 10 }, (_, index) => createChange("AAAUSDT", 101 + index, {}));

    buffer.addChangeList(extraChangeList);

    expect(onOverflow).toHaveBeenCalledTimes(1);
    expect(buffer.getPendingCount()).toBe(100);

    buffer.addChangeList([createChange("AAAUSDT", 111, {})]);

    expect(onOverflow).toHaveBeenCalledTimes(2);
    expect(onOverflow).toHaveBeenLastCalledWith(11);
    expect(buffer.getPendingCount()).toBe(90);

    const takenList = buffer.takeAll();

    expect(takenList[0]?.time).toBe(BASE_TIME + 22 * MINUTE_MS);
    expect(takenList[89]?.time).toBe(BASE_TIME + 111 * MINUTE_MS);
  });

  it("drops the oldest changes on overflow after a restore", () => {
    const { buffer, onOverflow } = createBuffer(2);

    buffer.addChangeList([createChange("AAAUSDT", 5, {}), createChange("AAAUSDT", 6, {})]);
    buffer.restoreChangeList([createChange("AAAUSDT", 1, {})]);

    expect(onOverflow).toHaveBeenCalledTimes(1);
    expect(onOverflow).toHaveBeenCalledWith(2);
    expect(buffer.takeAll().map((change) => change.time)).toEqual([BASE_TIME + 6 * MINUTE_MS]);
  });

  it("drops changes of a single minute by symbol order on overflow", () => {
    const { buffer, onOverflow } = createBuffer(4);

    buffer.addChangeList([
      createChange("EEEUSDT", 0, {}),
      createChange("CCCUSDT", 0, {}),
      createChange("AAAUSDT", 0, {}),
      createChange("DDDUSDT", 0, {}),
      createChange("BBBUSDT", 0, {}),
    ]);

    expect(onOverflow).toHaveBeenCalledTimes(1);
    expect(onOverflow).toHaveBeenCalledWith(2);
    expect(buffer.getPendingCount()).toBe(3);
    expect(buffer.takeAll().map((change) => change.symbol)).toEqual(["CCCUSDT", "DDDUSDT", "EEEUSDT"]);
  });

  describe.each([
    { earlierCanCreate: false, laterCanCreate: false, expectedOpen: 100 },
    { earlierCanCreate: true, laterCanCreate: false, expectedOpen: 100 },
    { earlierCanCreate: false, laterCanCreate: true, expectedOpen: 130 },
    { earlierCanCreate: true, laterCanCreate: true, expectedOpen: 100 },
  ])(
    "merge with earlier isCreationAllowed $earlierCanCreate and later isCreationAllowed $laterCanCreate",
    ({ earlierCanCreate, laterCanCreate, expectedOpen }) => {
      const earlier = createChange("AAAUSDT", 0, {
        open: 100,
        high: 110,
        low: 95,
        close: 105,
        isCreationAllowed: earlierCanCreate,
      });
      const later = createChange("AAAUSDT", 0, {
        open: 130,
        high: 140,
        low: 90,
        close: 135,
        isCreationAllowed: laterCanCreate,
      });
      const expected = createChange("AAAUSDT", 0, {
        open: expectedOpen,
        high: 140,
        low: 90,
        close: 135,
        isCreationAllowed: earlierCanCreate || laterCanCreate,
      });

      it("addChangeList", () => {
        const { buffer } = createBuffer(100);

        buffer.addChangeList([{ ...earlier }]);
        buffer.addChangeList([{ ...later }]);

        expect(buffer.takeAll()).toEqual([expected]);
      });

      it("restoreChangeList", () => {
        const { buffer } = createBuffer(100);

        buffer.addChangeList([{ ...later }]);
        buffer.restoreChangeList([{ ...earlier }]);

        expect(buffer.takeAll()).toEqual([expected]);
      });
    },
  );

  it("does not change a stored change when the caller mutates the original", () => {
    const { buffer } = createBuffer(100);
    const original = createChange("AAAUSDT", 0, { close: 100 });

    buffer.addChangeList([original]);
    original.close = 999;
    original.high = 999;

    expect(buffer.takeAll()).toEqual([createChange("AAAUSDT", 0, { close: 100 })]);
  });

  it("does not change a restored change when the caller mutates the original", () => {
    const { buffer } = createBuffer(100);
    const original = createChange("AAAUSDT", 0, { close: 100 });

    buffer.restoreChangeList([original]);
    original.close = 999;

    expect(buffer.takeAll()).toEqual([createChange("AAAUSDT", 0, { close: 100 })]);
  });
});
