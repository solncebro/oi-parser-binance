interface KlineBufferOverflowHandler {
  (droppedCount: number): void;
}

interface CreateKlineChangeBufferArgs {
  maxPendingCount: number;
  onOverflow: KlineBufferOverflowHandler;
}

export type { CreateKlineChangeBufferArgs };
