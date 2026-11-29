const WRITE_CHUNK_SIZE = 1000;

function splitIntoWriteChunkList<Item>(itemList: Item[]): Item[][] {
  const chunkList: Item[][] = [];

  for (let startIndex = 0; startIndex < itemList.length; startIndex += WRITE_CHUNK_SIZE) {
    chunkList.push(itemList.slice(startIndex, startIndex + WRITE_CHUNK_SIZE));
  }

  return chunkList;
}

export { splitIntoWriteChunkList, WRITE_CHUNK_SIZE };
