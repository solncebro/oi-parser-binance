interface CreateSnapshotArgs {
  count?: number;
  countByOutcome?: Record<string, number>;
  countByAddress?: Record<string, number>;
  maxUsedWeightByAddress?: Record<string, number>;
  failureCount?: number;
  pausedAddressList?: string[];
}

export type { CreateSnapshotArgs };
