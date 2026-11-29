import type { Logger } from "pino";

interface LogRecord {
  level: number;
  msg: string;
  [field: string]: unknown;
}

interface MemoryLogger {
  logger: Logger;
  recordList: LogRecord[];
}

export type { LogRecord, MemoryLogger };
