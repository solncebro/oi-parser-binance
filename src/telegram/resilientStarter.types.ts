import type { Logger } from "pino";

interface ResilientStarterArgs {
  attempt: () => Promise<void>;
  retryDelayMs: number;
  label: string;
  logger: Logger;
}

interface ResilientStarter {
  start(): Promise<void>;
  requestRetry(): void;
  stop(): void;
}

export type { ResilientStarter, ResilientStarterArgs };
