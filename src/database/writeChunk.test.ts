import { describe, expect, it } from "vitest";
import { splitIntoWriteChunkList, WRITE_CHUNK_SIZE } from "./writeChunk.js";

function createItemList(length: number): number[] {
  return Array.from({ length }, (_item, index) => index);
}

describe("splitIntoWriteChunkList", () => {
  it("uses chunks of 1000 rows", () => {
    expect(WRITE_CHUNK_SIZE).toBe(1000);
  });

  it.each([
    [0, []],
    [1, [1]],
    [1000, [1000]],
    [1001, [1000, 1]],
    [2500, [1000, 1000, 500]],
  ])("splits %i items into chunks of sizes %j", (length, expectedSizeList) => {
    const chunkList = splitIntoWriteChunkList(createItemList(length));

    expect(chunkList.map((chunk) => chunk.length)).toEqual(expectedSizeList);
    expect(chunkList.flat()).toEqual(createItemList(length));
  });
});
