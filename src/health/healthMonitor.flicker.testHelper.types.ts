interface TimedMessage {
  atMs: number;
  text: string;
}

interface RunFlickerArgs {
  kind: "silence" | "disk";
  periodMs: number;
  badMs: number;
  durationMs: number;
  heartbeatFilePath: string;
}

interface FlickerResult {
  messageList: TimedMessage[];
  episodeCount: number;
}

export type { FlickerResult, RunFlickerArgs, TimedMessage };
