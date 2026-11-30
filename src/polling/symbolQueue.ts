import type { SymbolListDiff, SymbolQueue } from "./symbolQueue.types.js";

function createSymbolQueue(): SymbolQueue {
  let symbolList: string[] = [];
  let symbolSet = new Set<string>();
  const excludedSymbolSet = new Set<string>();
  let retryList: string[] = [];
  const retryMarkedSymbolSet = new Set<string>();
  let lastTakenIndex = -1;

  function findLastTakenIndexForNewList(newSymbolList: string[]): number {
    const newIndexBySymbol = new Map<string, number>();

    newSymbolList.forEach((symbol, index) => {
      if (!newIndexBySymbol.has(symbol)) {
        newIndexBySymbol.set(symbol, index);
      }
    });

    for (const oldSymbol of symbolList.slice(lastTakenIndex + 1)) {
      const newIndex = newIndexBySymbol.get(oldSymbol);

      if (newIndex !== undefined) {
        return newIndex - 1;
      }
    }

    return -1;
  }

  function replaceSymbolList(newSymbolList: string[]): SymbolListDiff {
    const newSymbolSet = new Set(newSymbolList);
    const diff: SymbolListDiff = {
      addedSymbolList: newSymbolList.filter((symbol) => !symbolSet.has(symbol)),
      removedSymbolList: symbolList.filter((symbol) => !newSymbolSet.has(symbol)),
    };

    lastTakenIndex = findLastTakenIndexForNewList(newSymbolList);
    symbolList = [...newSymbolList];
    symbolSet = newSymbolSet;
    excludedSymbolSet.clear();
    retryList = [];
    retryMarkedSymbolSet.clear();

    return diff;
  }

  function isTakeable(symbol: string): boolean {
    return symbolSet.has(symbol) && !excludedSymbolSet.has(symbol);
  }

  function takeNextRetry(): string | null {
    while (retryList.length > 0) {
      const retrySymbol = retryList.shift();

      if (retrySymbol !== undefined && isTakeable(retrySymbol)) {
        return retrySymbol;
      }
    }

    return null;
  }

  function takeNextInCircle(): string | null {
    for (let step = 1; step <= symbolList.length; step += 1) {
      const candidateIndex = (lastTakenIndex + step) % symbolList.length;
      const candidate = symbolList[candidateIndex];

      if (candidate !== undefined && !excludedSymbolSet.has(candidate)) {
        lastTakenIndex = candidateIndex;
        retryMarkedSymbolSet.delete(candidate);

        return candidate;
      }
    }

    return null;
  }

  function takeNext(): string | null {
    return takeNextRetry() ?? takeNextInCircle();
  }

  function requestRetry(symbol: string): void {
    if (!isTakeable(symbol) || retryMarkedSymbolSet.has(symbol)) {
      return;
    }

    retryMarkedSymbolSet.add(symbol);
    retryList.push(symbol);
  }

  function excludeUntilRefresh(symbol: string): void {
    if (symbolSet.has(symbol)) {
      excludedSymbolSet.add(symbol);
    }
  }

  function getSize(): number {
    return symbolSet.size - excludedSymbolSet.size;
  }

  function getTakeableSymbolList(): string[] {
    return symbolList.filter((symbol) => !excludedSymbolSet.has(symbol));
  }

  return {
    replaceSymbolList,
    takeNext,
    requestRetry,
    excludeUntilRefresh,
    isTakeable,
    getSize,
    getTakeableSymbolList,
  };
}

export { createSymbolQueue };
