import type { KlineChangeBuffer, MinuteKlineChange } from "../shared/oiParser.types.js";
import type { CreateKlineChangeBufferArgs } from "./klineChangeBuffer.types.js";

const OVERFLOW_KEEP_SHARE = 0.9;

function createChangeKey(change: MinuteKlineChange): string {
  return `${change.symbol}|${String(change.time)}`;
}

function compareChangeByTimeAndSymbol(first: MinuteKlineChange, second: MinuteKlineChange): number {
  if (first.time !== second.time) {
    return first.time - second.time;
  }

  if (first.symbol === second.symbol) {
    return 0;
  }

  return first.symbol < second.symbol ? -1 : 1;
}

function mergeChange(earlier: MinuteKlineChange, later: MinuteKlineChange): MinuteKlineChange {
  const isOpenFromLater = !earlier.isCreationAllowed && later.isCreationAllowed;

  return {
    symbol: earlier.symbol,
    time: earlier.time,
    open: isOpenFromLater ? later.open : earlier.open,
    high: Math.max(earlier.high, later.high),
    low: Math.min(earlier.low, later.low),
    close: later.close,
    isCreationAllowed: earlier.isCreationAllowed || later.isCreationAllowed,
  };
}

function createKlineChangeBuffer(args: CreateKlineChangeBufferArgs): KlineChangeBuffer {
  const { maxPendingCount, onOverflow } = args;
  const pendingChangeByKey = new Map<string, MinuteKlineChange>();

  function dropOverflow(): void {
    if (pendingChangeByKey.size <= maxPendingCount) {
      return;
    }

    const keepCount = Math.floor(maxPendingCount * OVERFLOW_KEEP_SHARE);
    const droppedCount = pendingChangeByKey.size - keepCount;

    const oldestChangeList = [...pendingChangeByKey.values()].sort(compareChangeByTimeAndSymbol).slice(0, droppedCount);

    for (const change of oldestChangeList) {
      pendingChangeByKey.delete(createChangeKey(change));
    }

    onOverflow(droppedCount);
  }

  function addChangeList(changeList: MinuteKlineChange[]): void {
    for (const change of changeList) {
      const key = createChangeKey(change);
      const pendingChange = pendingChangeByKey.get(key);

      pendingChangeByKey.set(key, pendingChange === undefined ? { ...change } : mergeChange(pendingChange, change));
    }

    dropOverflow();
  }

  function restoreChangeList(changeList: MinuteKlineChange[]): void {
    for (const change of changeList) {
      const key = createChangeKey(change);
      const pendingChange = pendingChangeByKey.get(key);

      pendingChangeByKey.set(key, pendingChange === undefined ? { ...change } : mergeChange(change, pendingChange));
    }

    dropOverflow();
  }

  function takeAll(): MinuteKlineChange[] {
    const changeList = [...pendingChangeByKey.values()].sort(compareChangeByTimeAndSymbol);

    pendingChangeByKey.clear();

    return changeList;
  }

  function getPendingCount(): number {
    return pendingChangeByKey.size;
  }

  return { addChangeList, takeAll, restoreChangeList, getPendingCount };
}

export { createKlineChangeBuffer };
