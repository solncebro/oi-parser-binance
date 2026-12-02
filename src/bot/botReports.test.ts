import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BotReportEnum } from "./bot.types.js";
import type { ActiveProblem, ProblemEvent } from "./bot.types.js";
import { expectValidLayout, readPlainText } from "./botMarkup.testHelper.js";
import type { BotReports } from "./botReports.types.js";
import { createSnapshot } from "./snapshotRing.testHelper.js";
import type { BotReportsHarness } from "./botReports.testHelper.types.js";
import { createBotReportsHarness } from "./botReports.testHelper.js";

const SERVER_TIME_MS = Date.UTC(2026, 10, 29, 12, 31, 40);
const STARTED_AT_MS = Date.UTC(2026, 10, 29, 8, 49, 29);
const TIME_LINE = "2026-11-29 12:31 UTC";
const DATABASE_ERROR_LINE = "Database unavailable: connect failed postgres://***";

function readLineList(text: string): string[] {
  expectValidLayout(text);

  return readPlainText(text)
    .split("\n")
    .filter((line) => line.length > 0);
}

describe("bot reports", () => {
  let harness: BotReportsHarness;
  let reports: BotReports;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SERVER_TIME_MS);
    harness = createBotReportsHarness({ appStartedAtMs: STARTED_AT_MS, pollingStartedAtMs: STARTED_AT_MS });
    reports = harness.reports;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("builds the status from the memory, the problem source and the two database queries", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);
    harness.database.readCoverage.mockResolvedValue({
      minuteCountBySymbol: { AAAUSDT: 60, BBBUSDT: 57 },
      lastMinuteSymbolCount: 2,
    });
    harness.database.readLastTimeBySymbol.mockResolvedValue({
      AAAUSDT: SERVER_TIME_MS - 13_000,
      BBBUSDT: SERVER_TIME_MS - 193_000,
    });
    harness.snapshotRing.add(
      createSnapshot({
        count: 400,
        countByAddress: { "203.0.113.10": 400 },
        maxUsedWeightByAddress: { "203.0.113.10": 390 },
      }),
    );
    harness.problemSource.activeProblemList.push({ key: "k", title: "T", text: "x", sinceMs: SERVER_TIME_MS });

    expect(readLineList(await reports.build(BotReportEnum.Status))).toEqual([
      "🔴 STATUS — 1 PROBLEM",
      TIME_LINE,
      "Active problems",
      "• T — 0 s",
      "Details: /problems",
      "App",
      "Version           01234567",
      "Uptime            3 h 42 min",
      "Coins",
      "In list           3",
      "Full last minute  2",
      "With gaps, 1 h    2 ⚠️",
      "Data lag",
      "Median            1 min 43 s",
      "Worst             3 min 13 s",
      "Requests per minute · avg of 1 min",
      "Address 1         400",
      "Total             400",
      "Peak load         16% of 2400",
      "Health",
      "Paused addresses  none",
      "Exchange errors   0",
      "Write failures    0",
    ]);
  });

  it("names every active problem in the status", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);
    harness.problemSource.activeProblemList.push(
      { key: "a", title: "Exchange silent", text: "x", sinceMs: SERVER_TIME_MS - 120_000 },
      { key: "b", title: "Data lag", text: "y", sinceMs: SERVER_TIME_MS - 3_600_000 },
    );

    const lineList = readLineList(await reports.build(BotReportEnum.Status));

    expect(lineList[0]).toBe("🔴 STATUS — 2 PROBLEMS");
    expect(lineList).toContain("• Exchange silent — 2 min");
    expect(lineList).toContain("• Data lag — 1 h");
  });

  it("puts the time line second in all four reports", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);
    harness.database.readCoverage.mockResolvedValue({ minuteCountBySymbol: { AAAUSDT: 60 }, lastMinuteSymbolCount: 1 });
    harness.database.readLastTimeBySymbol.mockResolvedValue({ AAAUSDT: SERVER_TIME_MS - 5000 });

    for (const report of [BotReportEnum.Status, BotReportEnum.Gaps, BotReportEnum.Lag, BotReportEnum.Problems]) {
      expect(readLineList(await reports.build(report))[1]).toBe(TIME_LINE);
    }
  });

  it("asks the database for the last whole hour before the current minute, by the database clock", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);

    await reports.build(BotReportEnum.Gaps);

    expect(harness.database.readCoverage).toHaveBeenCalledWith({
      windowStartMs: Date.UTC(2026, 10, 29, 11, 31),
      windowEndMs: Date.UTC(2026, 10, 29, 12, 31),
      lastMinuteStartMs: Date.UTC(2026, 10, 29, 12, 30),
    });
    expect(harness.database.readLastTimeBySymbol).not.toHaveBeenCalled();
  });

  it("expects fewer minutes after a recent start and writes it in the gaps header", async () => {
    harness = createBotReportsHarness({
      appStartedAtMs: STARTED_AT_MS,
      pollingStartedAtMs: Date.UTC(2026, 10, 29, 11, 54, 10),
    });
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);
    harness.database.readCoverage.mockResolvedValue({
      minuteCountBySymbol: { BTCUSDT: 30 },
      lastMinuteSymbolCount: 1,
    });

    expect(readLineList(await harness.reports.build(BotReportEnum.Gaps))).toEqual([
      "🟡 GAPS — last 35 min (since the start)",
      TIME_LINE,
      "Summary",
      "Coins with gaps   3 of 3",
      "Minutes missing   75",
      "No rows at all    2 coins",
      "Coin             Have  Missing",
      "BTCUSDT         30/35        5",
      "Shown 1 of 1, worst first",
    ]);
  });

  it("asks for the last rows of the last hour for the lag and does not read the coverage", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);
    harness.database.readLastTimeBySymbol.mockResolvedValue({ AAAUSDT: SERVER_TIME_MS - 5000 });

    const text = await reports.build(BotReportEnum.Lag);

    expect(harness.database.readLastTimeBySymbol).toHaveBeenCalledWith(SERVER_TIME_MS - 3_600_000);
    expect(harness.database.readCoverage).not.toHaveBeenCalled();
    expect(readLineList(text)).toContain("AAAUSDT         5 s");
  });

  it("builds the problems from the source without touching the database", async () => {
    const eventList: ProblemEvent[] = [
      { atMs: SERVER_TIME_MS, kind: "raised", key: "k", title: "Data gap", durationMs: null },
    ];
    const activeProblemList: ActiveProblem[] = [];

    harness.problemSource.eventList.push(...eventList);
    harness.problemSource.activeProblemList.push(...activeProblemList);

    expect(readLineList(await reports.build(BotReportEnum.Problems))).toEqual([
      "🟢 PROBLEMS — none active",
      TIME_LINE,
      "Recent events",
      "11-29 12:31 🔴 Data gap — raised",
    ]);
    expect(harness.problemSource.getRecentEventList).toHaveBeenCalledWith(10);
    expect(harness.database.readServerTimeMs).not.toHaveBeenCalled();
  });

  it("answers with the database line and a safe text when the database fails, in every report that needs it", async () => {
    harness.database.readServerTimeMs.mockRejectedValue(new Error("connect failed postgres://u:secretPassword9@h/db"));

    expect(readLineList(await reports.build(BotReportEnum.Gaps))).toEqual(["⚠️ GAPS", TIME_LINE, DATABASE_ERROR_LINE]);
    expect(readLineList(await reports.build(BotReportEnum.Lag))).toEqual(["⚠️ LAG", TIME_LINE, DATABASE_ERROR_LINE]);

    const statusLineList = readLineList(await reports.build(BotReportEnum.Status));

    expect(statusLineList).toContain("In list           3");
    expect(statusLineList).toContain(`⚠️ ${DATABASE_ERROR_LINE}`);
    expect(harness.memoryLogger.recordList.filter((record) => record.level === 50)).toHaveLength(3);
    expect(JSON.stringify(harness.memoryLogger.recordList)).not.toContain("secretPassword9");
  });

  it("answers with the database line when a later query fails", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);
    harness.database.readCoverage.mockRejectedValue(new Error("canceling statement due to statement timeout"));

    expect(readLineList(await reports.build(BotReportEnum.Gaps))).toEqual([
      "⚠️ GAPS",
      TIME_LINE,
      "Database unavailable: canceling statement due to statement timeout",
    ]);
  });

  it("builds a status with no rows in the last hour", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);

    const lineList = readLineList(await reports.build(BotReportEnum.Status));

    expect(lineList).toContain("Full last minute  0");
    expect(lineList).toContain("With gaps, 1 h    3 ⚠️");
    expect(lineList).toContain("No rows in the last 60 min");
    expect(lineList).toContain("No minute summaries yet");
  });

  it("uses only the last ten snapshots in the status", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);

    for (let index = 0; index < 20; index += 1) {
      harness.snapshotRing.add(createSnapshot({ count: index < 10 ? 1000 : 100 }));
    }

    const lineList = readLineList(await reports.build(BotReportEnum.Status));

    expect(lineList).toContain("Requests per minute · avg of 10 min");
    expect(lineList).toContain("Total             100");
  });
});
