import pino from "pino";

import type { LogRecord, MemoryLogger } from "./memoryLogger.testHelper.types.js";

function createMemoryLogger(): MemoryLogger {
  const recordList: LogRecord[] = [];
  const logger = pino(
    { level: "debug" },
    {
      write: (line: string): void => {
        recordList.push(JSON.parse(line) as LogRecord);
      },
    },
  );

  return { logger, recordList };
}

export { createMemoryLogger };
