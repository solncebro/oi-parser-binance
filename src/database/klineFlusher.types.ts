import type { KlineChangeBuffer, KlineWriteResult, KlineWriter } from "../shared/oiParser.types.js";

interface KlineFlusherEvents {
  onWriteSucceeded(result: KlineWriteResult): void;
  onWriteFailed(error: unknown): void;
}

interface CreateKlineFlusherArgs {
  buffer: KlineChangeBuffer;
  writer: KlineWriter;
  flushIntervalMs: number;
  events: KlineFlusherEvents;
}

interface KlineFlusher {
  start(): void;
  stop(): Promise<void>;
}

export type { CreateKlineFlusherArgs, KlineFlusher };
