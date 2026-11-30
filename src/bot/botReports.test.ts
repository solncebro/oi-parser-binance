import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BotReportEnum } from "./bot.types.js";
import type { ActiveProblem, ProblemEvent } from "./bot.types.js";
import type { BotReports } from "./botReports.types.js";
import { createSnapshot } from "./snapshotRing.testHelper.js";
import type { BotReportsHarness } from "./botReports.testHelper.types.js";
import { createBotReportsHarness } from "./botReports.testHelper.js";

const SERVER_TIME_MS = Date.UTC(2026, 10, 29, 12, 31, 40);
const STARTED_AT_MS = Date.UTC(2026, 10, 29, 8, 49, 29);

describe("bot reports", () => {
  let harness: BotReportsHarness;
  let reports: BotReports;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SERVER_TIME_MS);
    harness = createBotReportsHarness({ startedAtMs: STARTED_AT_MS });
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

    expect((await reports.build(BotReportEnum.Status)).split("\n")).toEqual([
      "Status 2026-11-29 12:31 UTC",
      "Verdict: PROBLEMS — 1 active, see /problems",
      "Version 01234567, uptime 3 h 42 min",
      "Coins: 3 in list; 2 complete in the last full minute; 2 with gaps in the last hour",
      "Data lag: median 1 min 43 s, max 3 min 13 s",
      "Requests (last 10 min): 400 per minute (address 1: 400); peak weight 390 of 2400",
      "Paused addresses: none; exchange errors: 0; write failures: 0",
    ]);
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
    harness = createBotReportsHarness({ startedAtMs: Date.UTC(2026, 10, 29, 11, 54, 10) });
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);
    harness.database.readCoverage.mockResolvedValue({
      minuteCountBySymbol: { BTCUSDT: 30 },
      lastMinuteSymbolCount: 1,
    });

    expect((await harness.reports.build(BotReportEnum.Gaps)).split("\n")).toEqual([
      "Gaps in the last 60 min (expected 36 min per coin)",
      "BTCUSDT  30/36  6",
      "2 coins without any row",
      "Total: 3 coins with gaps, 78 minutes missing",
    ]);
  });

  it("asks for the last rows of the last hour for the lag and does not read the coverage", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);
    harness.database.readLastTimeBySymbol.mockResolvedValue({ AAAUSDT: SERVER_TIME_MS - 5000 });

    const text = await reports.build(BotReportEnum.Lag);

    expect(harness.database.readLastTimeBySymbol).toHaveBeenCalledWith(SERVER_TIME_MS - 3_600_000);
    expect(harness.database.readCoverage).not.toHaveBeenCalled();
    expect(text.split("\n")[0]).toBe("AAAUSDT  5 s");
  });

  it("builds the problems from the source without touching the database", async () => {
    const eventList: ProblemEvent[] = [
      { atMs: SERVER_TIME_MS, kind: "raised", key: "k", title: "Data gap", durationMs: null },
    ];
    const activeProblemList: ActiveProblem[] = [];

    harness.problemSource.eventList.push(...eventList);
    harness.problemSource.activeProblemList.push(...activeProblemList);

    expect(await reports.build(BotReportEnum.Problems)).toBe(
      "No active problems\nRecent events:\n12:31 raised: Data gap",
    );
    expect(harness.problemSource.getRecentEventList).toHaveBeenCalledWith(10);
    expect(harness.database.readServerTimeMs).not.toHaveBeenCalled();
  });

  it("answers with the database line and a safe text when the database fails, in every report that needs it", async () => {
    harness.database.readServerTimeMs.mockRejectedValue(new Error("connect failed postgres://u:secretPassword9@h/db"));

    expect(await reports.build(BotReportEnum.Gaps)).toBe("Database unavailable: connect failed postgres://***");
    expect(await reports.build(BotReportEnum.Lag)).toBe("Database unavailable: connect failed postgres://***");
    expect((await reports.build(BotReportEnum.Status)).split("\n").slice(3, 5)).toEqual([
      "Coins: 3 in list",
      "Database unavailable: connect failed postgres://***",
    ]);
    expect(harness.memoryLogger.recordList.filter((record) => record.level === 50)).toHaveLength(3);
    expect(JSON.stringify(harness.memoryLogger.recordList)).not.toContain("secretPassword9");
  });

  it("answers with the database line when a later query fails", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);
    harness.database.readCoverage.mockRejectedValue(new Error("canceling statement due to statement timeout"));

    expect(await reports.build(BotReportEnum.Gaps)).toBe(
      "Database unavailable: canceling statement due to statement timeout",
    );
  });

  it("builds a status with no rows in the last hour", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);

    const lineList = (await reports.build(BotReportEnum.Status)).split("\n");

    expect(lineList[3]).toBe("Coins: 3 in list; 0 complete in the last full minute; 3 with gaps in the last hour");
    expect(lineList[4]).toBe("Data lag: no rows in the last 60 min");
    expect(lineList[5]).toBe("Requests (last 10 min): no minute summaries yet");
  });

  it("uses only the last ten snapshots in the status", async () => {
    harness.database.readServerTimeMs.mockResolvedValue(SERVER_TIME_MS);

    for (let index = 0; index < 20; index += 1) {
      harness.snapshotRing.add(createSnapshot({ count: index < 10 ? 1000 : 100 }));
    }

    expect((await reports.build(BotReportEnum.Status)).split("\n")[5]).toContain("100 per minute");
  });
});
