interface BuildSweepScheduleArgs {
  addressCount: number;
  symbolCount: number;
  budgetPerAddress: number;
  denseWindowStartMs: number;
  denseWindowEndMs: number;
  denseSweepSharePercent: number;
  endGuardMs: number;
}

interface SweepScheduleEntry {
  offsetMs: number;
  addressIndex: number;
}

interface SweepSchedule {
  sweepsPerAddress: number;
  sweepList: SweepScheduleEntry[];
}

export type { BuildSweepScheduleArgs, SweepSchedule, SweepScheduleEntry };
