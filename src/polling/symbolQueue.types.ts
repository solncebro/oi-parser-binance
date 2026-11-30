interface SymbolListDiff {
  addedSymbolList: string[];
  removedSymbolList: string[];
}

interface SymbolQueue {
  replaceSymbolList(symbolList: string[]): SymbolListDiff;
  takeNext(): string | null;
  requestRetry(symbol: string): void;
  excludeUntilRefresh(symbol: string): void;
  isTakeable(symbol: string): boolean;
  getSize(): number;
  getTakeableSymbolList(): string[];
}

export type { SymbolListDiff, SymbolQueue };
