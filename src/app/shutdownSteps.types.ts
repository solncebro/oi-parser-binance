interface ShutdownStep {
  label: string;
  run(): Promise<void> | void;
}

interface ShutdownStepFailureHandler {
  (label: string, error: unknown): void;
}

export type { ShutdownStep, ShutdownStepFailureHandler };
