interface RunMainUntilSignalArgs {
  preloadCodeList: string[];
  waitTimeoutMs?: number;
  databaseUrl?: string;
  sourceAddressList?: string;
  isSignalWanted?: boolean;
}

interface MainProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export type { MainProcessResult, RunMainUntilSignalArgs };
