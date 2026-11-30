import { MINUTE_MS } from "../shared/time.js";
import { BotReportEnum } from "./bot.types.js";
import { buildGapsText, buildLagText, buildProblemsText, buildStatusText } from "./botText.js";
import type { BotReports, CreateBotReportsArgs, DatabaseView, ReadDatabaseViewArgs } from "./botReports.types.js";
import { analyzeCoverage, analyzeLag, computeCoverageWindow, LAG_LOOKBACK_MINUTE_COUNT } from "./coverageAnalysis.js";
import { toSafeErrorText } from "./safeErrorText.js";

const STATUS_SNAPSHOT_COUNT = 10;
const EVENT_LIMIT = 10;

function createBotReports(args: CreateBotReportsArgs): BotReports {
  const { database, logger } = args;

  async function readDatabaseView(viewArgs: ReadDatabaseViewArgs): Promise<DatabaseView> {
    try {
      const serverTimeMs = await database.readServerTimeMs();
      const window = computeCoverageWindow({ serverTimeMs, startedAtMs: args.startedAtMs });
      let coverage = null;
      let lag = null;

      if (viewArgs.isCoverageNeeded) {
        const rows = await database.readCoverage({
          windowStartMs: window.startMs,
          windowEndMs: window.endMs,
          lastMinuteStartMs: window.lastMinuteStartMs,
        });

        coverage = analyzeCoverage({
          minuteCountBySymbol: rows.minuteCountBySymbol,
          lastMinuteSymbolCount: rows.lastMinuteSymbolCount,
          symbolCount: args.readSymbolCount(),
          expectedMinuteCount: window.expectedMinuteCount,
        });
      }

      if (viewArgs.isLagNeeded) {
        const lastTimeBySymbol = await database.readLastTimeBySymbol(
          serverTimeMs - LAG_LOOKBACK_MINUTE_COUNT * MINUTE_MS,
        );

        lag = analyzeLag({ lastTimeBySymbol, serverTimeMs });
      }

      return { coverage, lag, expectedMinuteCount: window.expectedMinuteCount, databaseErrorText: null };
    } catch (error) {
      const databaseErrorText = toSafeErrorText(error);

      logger.error({ errorText: databaseErrorText }, "bot database query failed");

      return { coverage: null, lag: null, expectedMinuteCount: 0, databaseErrorText };
    }
  }

  async function buildStatus(): Promise<string> {
    const view = await readDatabaseView({ isCoverageNeeded: true, isLagNeeded: true });
    const nowMs = Date.now();

    return buildStatusText({
      nowMs,
      appVersion: args.appVersion,
      uptimeMs: nowMs - args.startedAtMs,
      sourceAddressList: args.sourceAddressList,
      snapshotList: args.snapshotRing.getRecentList(STATUS_SNAPSHOT_COUNT),
      symbolCount: args.readSymbolCount(),
      activeProblemCount: args.problemSource.getActiveProblemList().length,
      coverage: view.coverage,
      lag: view.lag,
      databaseErrorText: view.databaseErrorText,
    });
  }

  async function buildGaps(): Promise<string> {
    const view = await readDatabaseView({ isCoverageNeeded: true, isLagNeeded: false });

    return buildGapsText({
      expectedMinuteCount: view.expectedMinuteCount,
      coverage: view.coverage,
      databaseErrorText: view.databaseErrorText,
    });
  }

  async function buildLag(): Promise<string> {
    const view = await readDatabaseView({ isCoverageNeeded: false, isLagNeeded: true });

    return buildLagText({ lag: view.lag, databaseErrorText: view.databaseErrorText });
  }

  function buildProblems(): Promise<string> {
    return Promise.resolve(
      buildProblemsText({
        activeProblemList: args.problemSource.getActiveProblemList(),
        eventList: args.problemSource.getRecentEventList(EVENT_LIMIT),
      }),
    );
  }

  function build(report: BotReportEnum): Promise<string> {
    switch (report) {
      case BotReportEnum.Status:
        return buildStatus();
      case BotReportEnum.Gaps:
        return buildGaps();
      case BotReportEnum.Lag:
        return buildLag();
      case BotReportEnum.Problems:
        return buildProblems();
    }
  }

  return { build };
}

export { createBotReports };
