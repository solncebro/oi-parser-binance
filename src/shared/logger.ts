import pino from "pino";
import type { DestinationStream, Logger } from "pino";

import type { CreateLoggerArgs } from "./logger.types.js";

function createLogger(args: CreateLoggerArgs, destination?: DestinationStream): Logger {
  return pino(
    {
      level: args.level,
      timestamp: pino.stdTimeFunctions.isoTime,
      base: { service: "oi-parser-binance", version: args.appVersion },
      redact: ["databaseUrl", "botToken", "*.databaseUrl", "*.botToken", "*.*.databaseUrl", "*.*.botToken"],
    },
    destination,
  );
}

export { createLogger };
