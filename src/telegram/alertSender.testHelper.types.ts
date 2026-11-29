interface CollectSendOffsetListArgs {
  key: string;
  baseIntervalMs: number;
  stepMs: number;
  durationMs: number;
}

interface TimerWithRef {
  hasRef?: () => boolean;
}

export type { CollectSendOffsetListArgs, TimerWithRef };
