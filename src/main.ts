import { createOiParserApp } from "./app/oiParserApp.js";
import { ReportedStartError } from "./app/reportedStartError.js";
import { createBinancePublicClient } from "./binance/binancePublicClient.js";
import { loadConfig } from "./config/env.js";
import type { AppConfig } from "./config/env.types.js";
import { readInterfaceAddressList } from "./polling/addressVerifier.js";
import { createLogger } from "./shared/logger.js";
import { PollModeEnum } from "./shared/oiParser.types.js";

const SHUTDOWN_HARD_EXIT_MS = 20_000;

function readConfigOrExit(): AppConfig {
  try {
    return loadConfig(process.env);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);

    return process.exit(1);
  }
}

function main(): void {
  const config = readConfigOrExit();
  const logger = createLogger({ level: config.logLevel, appVersion: config.appVersion });
  const app = createOiParserApp({
    config,
    logger,
    dependencies: {
      createClient: (sourceAddress) =>
        createBinancePublicClient({ sourceAddress, requestTimeoutMs: config.requestTimeoutMs }),
      readInterfaceAddressList,
      alertTransport: null,
    },
  });
  let isShuttingDown = false;
  let exitCode = 0;

  function requestShutdown(requestedExitCode: number): void {
    exitCode = Math.max(exitCode, requestedExitCode);

    if (isShuttingDown) {
      return;
    }

    isShuttingDown = true;

    setTimeout(() => {
      process.stderr.write(`Shutdown did not finish within ${String(SHUTDOWN_HARD_EXIT_MS)} ms, exiting\n`);
      process.exit(1);
    }, SHUTDOWN_HARD_EXIT_MS);

    app
      .stop()
      .then(() => {
        process.exit(exitCode);
      })
      .catch((error: unknown) => {
        logger.error({ err: error }, "Shutdown failed");
        process.exit(1);
      });
  }

  function reportFatalErrorThenShutdown(error: unknown): void {
    exitCode = Math.max(exitCode, 1);

    function shutdownAfterReport(): void {
      requestShutdown(1);
    }

    app.reportFatalError(error).then(shutdownAfterReport, shutdownAfterReport);
  }

  function handleSignal(signal: string): void {
    logger.info({ signal }, "Shutdown signal received");
    requestShutdown(0);
  }

  process.on("SIGTERM", handleSignal);
  process.on("SIGINT", handleSignal);
  process.on("uncaughtException", (error) => {
    logger.fatal({ err: error }, "Uncaught exception");
    reportFatalErrorThenShutdown(error);
  });
  process.on("unhandledRejection", (reason) => {
    logger.fatal({ err: reason }, "Unhandled promise rejection");
    reportFatalErrorThenShutdown(reason);
  });

  logger.info(
    {
      appVersion: config.appVersion,
      pollMode: config.pollMode,
      addressCount: config.sourceAddressList.length,
      weightBudgetPerAddress: config.weightBudgetPerAddress,
      ...(config.pollMode === PollModeEnum.Sweep
        ? {
            denseWindow: {
              startMs: config.denseWindowStartMs,
              endMs: config.denseWindowEndMs,
              sharePercent: config.denseSweepSharePercent,
            },
            endGuardMs: config.sweepEndGuardMs,
          }
        : {}),
    },
    "Starting oi-parser-binance",
  );

  app.start().catch((error: unknown) => {
    logger.fatal({ err: error }, "Application start failed");

    if (error instanceof ReportedStartError) {
      requestShutdown(1);

      return;
    }

    reportFatalErrorThenShutdown(error);
  });
}

main();
