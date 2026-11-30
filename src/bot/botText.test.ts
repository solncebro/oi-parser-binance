import { describe, expect, it } from "vitest";

import { analyzeCoverage, analyzeLag } from "./coverageAnalysis.js";
import { buildGapsText, buildLagText, buildProblemsText, buildStatusText, MAX_TEXT_LENGTH } from "./botText.js";
import type { BuildStatusTextArgs } from "./botText.types.js";
import { createSnapshot } from "./snapshotRing.testHelper.js";

const NOW_MS = Date.UTC(2026, 10, 29, 12, 31, 40);
const ADDRESS_ONE = "203.0.113.10";
const ADDRESS_TWO = "203.0.113.11";
const FULL_VERSION = "376637790123456789";

function createStatusArgs(overrides: Partial<BuildStatusTextArgs> = {}): BuildStatusTextArgs {
  const snapshotList = Array.from({ length: 10 }, () =>
    createSnapshot({
      count: 4200,
      countByAddress: { [ADDRESS_ONE]: 2100, [ADDRESS_TWO]: 2100 },
      maxUsedWeightByAddress: { [ADDRESS_ONE]: 2102, [ADDRESS_TWO]: 2050 },
      countByOutcome: { ok: 4200 },
    }),
  );

  return {
    nowMs: NOW_MS,
    appVersion: FULL_VERSION,
    uptimeMs: 3 * 3_600_000 + 42 * 60_000 + 11_000,
    sourceAddressList: [ADDRESS_ONE, ADDRESS_TWO],
    snapshotList,
    symbolCount: 522,
    activeProblemCount: 0,
    coverage: analyzeCoverage({
      minuteCountBySymbol: { AAAUSDT: 60, BBBUSDT: 50 },
      lastMinuteSymbolCount: 519,
      symbolCount: 522,
      expectedMinuteCount: 60,
    }),
    lag: analyzeLag({
      lastTimeBySymbol: { AAAUSDT: NOW_MS - 13_000, BBBUSDT: NOW_MS - 193_000, CCCUSDT: NOW_MS - 13_000 },
      serverTimeMs: NOW_MS,
    }),
    databaseErrorText: null,
    ...overrides,
  };
}

describe("status text", () => {
  it("writes the whole answer in the agreed lines", () => {
    expect(buildStatusText(createStatusArgs())).toBe(
      [
        "Status 2026-11-29 12:31 UTC",
        "Verdict: OK",
        "Version 37663779, uptime 3 h 42 min",
        "Coins: 522 in list; 519 complete in the last full minute; 521 with gaps in the last hour",
        "Data lag: median 13 s, max 3 min 13 s",
        "Requests (last 10 min): 4200 per minute (address 1: 2100, address 2: 2100); peak weight 2102 of 2400",
        "Paused addresses: none; exchange errors: 0; write failures: 0",
      ].join("\n"),
    );
  });

  it("says how many problems are active in the verdict", () => {
    const lineList = buildStatusText(createStatusArgs({ activeProblemCount: 2 })).split("\n");

    expect(lineList[1]).toBe("Verdict: PROBLEMS — 2 active, see /problems");
  });

  it("cuts the version to 8 characters", () => {
    expect(buildStatusText(createStatusArgs({ appVersion: "dev" }))).toContain("Version dev,");
    expect(buildStatusText(createStatusArgs({ appVersion: "0123456789abcdef" }))).toContain("Version 01234567,");
  });

  it("averages the requests over the snapshots it has", () => {
    const text = buildStatusText(
      createStatusArgs({
        snapshotList: [
          createSnapshot({ count: 100, countByAddress: { [ADDRESS_ONE]: 100 } }),
          createSnapshot({ count: 301, countByAddress: { [ADDRESS_ONE]: 201 } }),
        ],
        sourceAddressList: [ADDRESS_ONE],
      }),
    );

    expect(text).toContain("Requests (last 10 min): 201 per minute (address 1: 151); peak weight n/a");
  });

  it("names an address that is not in the list after the listed ones", () => {
    const text = buildStatusText(
      createStatusArgs({
        sourceAddressList: [ADDRESS_ONE],
        snapshotList: [
          createSnapshot({
            count: 10,
            countByAddress: { [ADDRESS_ONE]: 4, [ADDRESS_TWO]: 6 },
            pausedAddressList: [ADDRESS_TWO],
          }),
        ],
      }),
    );

    expect(text).toContain("Requests (last 10 min): 10 per minute (address 1: 4, address 2: 6)");
    expect(text).toContain("Paused addresses: address 2;");
  });

  it("lists the paused addresses of the latest snapshot, not of the older ones", () => {
    const text = buildStatusText(
      createStatusArgs({
        snapshotList: [
          createSnapshot({ count: 1, pausedAddressList: [ADDRESS_ONE] }),
          createSnapshot({ count: 1, pausedAddressList: [ADDRESS_TWO] }),
        ],
      }),
    );

    expect(text).toContain("Paused addresses: address 2;");
  });

  it("sums the exchange errors without the successful requests, and the write failures", () => {
    const text = buildStatusText(
      createStatusArgs({
        snapshotList: [
          createSnapshot({ count: 10, countByOutcome: { ok: 8, rateLimited: 2 }, failureCount: 1 }),
          createSnapshot({ count: 10, countByOutcome: { ok: 9, timeout: 1 }, failureCount: 2 }),
        ],
      }),
    );

    expect(text.split("\n")[6]).toBe("Paused addresses: none; exchange errors: 3; write failures: 3");
  });

  it("says so when there are no minute summaries yet", () => {
    const lineList = buildStatusText(createStatusArgs({ snapshotList: [] })).split("\n");

    expect(lineList[5]).toBe("Requests (last 10 min): no minute summaries yet");
    expect(lineList[6]).toBe("Paused addresses: n/a; exchange errors: n/a; write failures: n/a");
  });

  it("replaces the lines that need the database with one line and keeps the rest", () => {
    const lineList = buildStatusText(
      createStatusArgs({ coverage: null, lag: null, databaseErrorText: "connection refused" }),
    ).split("\n");

    expect(lineList).toEqual([
      "Status 2026-11-29 12:31 UTC",
      "Verdict: OK",
      "Version 37663779, uptime 3 h 42 min",
      "Coins: 522 in list",
      "Database unavailable: connection refused",
      "Requests (last 10 min): 4200 per minute (address 1: 2100, address 2: 2100); peak weight 2102 of 2400",
      "Paused addresses: none; exchange errors: 0; write failures: 0",
    ]);
  });

  it("says that there are no recent rows when the database has none", () => {
    expect(buildStatusText(createStatusArgs({ lag: null })).split("\n")[4]).toBe(
      "Data lag: no rows in the last 60 min",
    );
  });
});

describe("gaps text", () => {
  it("writes the header, the lines and the total", () => {
    const coverage = analyzeCoverage({
      minuteCountBySymbol: { BTCUSDT: 55, ETHUSDT: 59, SOLUSDT: 60 },
      lastMinuteSymbolCount: 3,
      symbolCount: 3,
      expectedMinuteCount: 60,
    });

    expect(buildGapsText({ expectedMinuteCount: 60, coverage, databaseErrorText: null })).toBe(
      [
        "Gaps in the last 60 min (expected 60 min per coin)",
        "BTCUSDT  55/60  5",
        "ETHUSDT  59/60  1",
        "Total: 2 coins with gaps, 6 minutes missing",
      ].join("\n"),
    );
  });

  it("uses the singular for one coin and one minute", () => {
    const coverage = analyzeCoverage({
      minuteCountBySymbol: { BTCUSDT: 59 },
      lastMinuteSymbolCount: 1,
      symbolCount: 1,
      expectedMinuteCount: 60,
    });

    expect(buildGapsText({ expectedMinuteCount: 60, coverage, databaseErrorText: null })).toContain(
      "Total: 1 coin with gaps, 1 minute missing",
    );
  });

  it("writes the shorter expected number after a recent start", () => {
    const coverage = analyzeCoverage({
      minuteCountBySymbol: { BTCUSDT: 30 },
      lastMinuteSymbolCount: 1,
      symbolCount: 1,
      expectedMinuteCount: 37,
    });

    expect(buildGapsText({ expectedMinuteCount: 37, coverage, databaseErrorText: null }).split("\n")).toEqual([
      "Gaps in the last 60 min (expected 37 min per coin)",
      "BTCUSDT  30/37  7",
      "Total: 1 coin with gaps, 7 minutes missing",
    ]);
  });

  it("shows only 20 lines but counts every coin in the total", () => {
    const minuteCountBySymbol: Record<string, number> = {};

    for (let index = 0; index < 30; index += 1) {
      minuteCountBySymbol[`COIN${String(index).padStart(2, "0")}USDT`] = 50;
    }

    const coverage = analyzeCoverage({
      minuteCountBySymbol,
      lastMinuteSymbolCount: 30,
      symbolCount: 30,
      expectedMinuteCount: 60,
    });
    const lineList = buildGapsText({ expectedMinuteCount: 60, coverage, databaseErrorText: null }).split("\n");

    expect(lineList).toHaveLength(22);
    expect(lineList[1]).toBe("COIN00USDT  50/60  10");
    expect(lineList[20]).toBe("COIN19USDT  50/60  10");
    expect(lineList[21]).toBe("Total: 30 coins with gaps, 300 minutes missing");
  });

  it("keeps Chinese coin names as they are", () => {
    const coverage = analyzeCoverage({
      minuteCountBySymbol: { 币安人生USDT: 50, 我踏马来了USDT: 58, BTCUSDT: 60 },
      lastMinuteSymbolCount: 3,
      symbolCount: 3,
      expectedMinuteCount: 60,
    });

    expect(buildGapsText({ expectedMinuteCount: 60, coverage, databaseErrorText: null }).split("\n")).toEqual([
      "Gaps in the last 60 min (expected 60 min per coin)",
      "币安人生USDT  50/60  10",
      "我踏马来了USDT  58/60  2",
      "Total: 2 coins with gaps, 12 minutes missing",
    ]);
  });

  it("names the coins without any row and counts them in the total", () => {
    const coverage = analyzeCoverage({
      minuteCountBySymbol: { BTCUSDT: 58 },
      lastMinuteSymbolCount: 1,
      symbolCount: 3,
      expectedMinuteCount: 60,
    });

    expect(buildGapsText({ expectedMinuteCount: 60, coverage, databaseErrorText: null }).split("\n")).toEqual([
      "Gaps in the last 60 min (expected 60 min per coin)",
      "BTCUSDT  58/60  2",
      "2 coins without any row",
      "Total: 3 coins with gaps, 122 minutes missing",
    ]);
  });

  it("says No gaps when there are none", () => {
    const coverage = analyzeCoverage({
      minuteCountBySymbol: { BTCUSDT: 60 },
      lastMinuteSymbolCount: 1,
      symbolCount: 1,
      expectedMinuteCount: 60,
    });

    expect(buildGapsText({ expectedMinuteCount: 60, coverage, databaseErrorText: null })).toBe(
      "Gaps in the last 60 min (expected 60 min per coin)\nNo gaps",
    );
  });

  it("writes only the database line when the database is unavailable", () => {
    expect(buildGapsText({ expectedMinuteCount: 0, coverage: null, databaseErrorText: "connection refused" })).toBe(
      "Database unavailable: connection refused",
    );
  });

  it("stays within the length limit by showing fewer lines, and keeps the total", () => {
    const minuteCountBySymbol: Record<string, number> = {};

    for (let index = 0; index < 20; index += 1) {
      minuteCountBySymbol[`${"Я".repeat(158)}${String(index).padStart(2, "0")}`] = 50;
    }

    const coverage = analyzeCoverage({
      minuteCountBySymbol,
      lastMinuteSymbolCount: 20,
      symbolCount: 20,
      expectedMinuteCount: 60,
    });
    const text = buildGapsText({ expectedMinuteCount: 60, coverage, databaseErrorText: null });

    expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
    expect(text.length).toBeGreaterThan(3300);
    expect(text.split("\n")).toHaveLength(21);
    expect(text).toContain("Total: 20 coins with gaps, 200 minutes missing");
  });
});

describe("lag text", () => {
  it("writes the coins from the largest lag, the median, the count behind and the explanation", () => {
    const lag = analyzeLag({
      lastTimeBySymbol: {
        AAAUSDT: NOW_MS - 13_000,
        BBBUSDT: NOW_MS - 193_000,
        CCCUSDT: NOW_MS - 400_000,
      },
      serverTimeMs: NOW_MS,
    });

    expect(buildLagText({ lag, databaseErrorText: null })).toBe(
      [
        "CCCUSDT  6 min 40 s",
        "BBBUSDT  3 min 13 s",
        "AAAUSDT  13 s",
        "Median 3 min 13 s, 1 coin behind more than 5 min",
        "Quiet coins lag normally: a row appears when the exchange updates the value.",
      ].join("\n"),
    );
  });

  it("shows only 15 coins", () => {
    const lastTimeBySymbol: Record<string, number> = {};

    for (let index = 1; index <= 20; index += 1) {
      lastTimeBySymbol[`COIN${String(index).padStart(2, "0")}USDT`] = NOW_MS - index * 1000;
    }

    const lineList = buildLagText({
      lag: analyzeLag({ lastTimeBySymbol, serverTimeMs: NOW_MS }),
      databaseErrorText: null,
    }).split("\n");

    expect(lineList).toHaveLength(17);
    expect(lineList[0]).toBe("COIN20USDT  20 s");
    expect(lineList[14]).toBe("COIN06USDT  6 s");
    expect(lineList[15]).toBe("Median 10 s, 0 coins behind more than 5 min");
  });

  it("keeps Chinese coin names as they are", () => {
    const lag = analyzeLag({ lastTimeBySymbol: { 币安人生USDT: NOW_MS - 61_000 }, serverTimeMs: NOW_MS });

    expect(buildLagText({ lag, databaseErrorText: null }).split("\n")[0]).toBe("币安人生USDT  1 min 1 s");
  });

  it("says so when there are no recent rows", () => {
    expect(buildLagText({ lag: null, databaseErrorText: null })).toBe("No rows in the last 60 min");
  });

  it("writes only the database line when the database is unavailable", () => {
    expect(buildLagText({ lag: null, databaseErrorText: "timeout" })).toBe("Database unavailable: timeout");
  });

  it("stays within the length limit and keeps the median and the explanation", () => {
    const lastTimeBySymbol: Record<string, number> = {};

    for (let index = 0; index < 15; index += 1) {
      lastTimeBySymbol[`${"Я".repeat(300)}${String(index).padStart(2, "0")}`] = NOW_MS - (index + 1) * 1000;
    }

    const text = buildLagText({ lag: analyzeLag({ lastTimeBySymbol, serverTimeMs: NOW_MS }), databaseErrorText: null });

    expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
    expect(text).toContain("Median 8 s,");
    expect(text.endsWith("a row appears when the exchange updates the value.")).toBe(true);
  });
});

describe("problems text", () => {
  it("says there are no active problems and no events", () => {
    expect(buildProblemsText({ activeProblemList: [], eventList: [] })).toBe("No active problems");
  });

  it("writes the active problems on one line each and the recent events", () => {
    const text = buildProblemsText({
      activeProblemList: [
        {
          key: "disk",
          title: "Disk is almost full",
          text: "Free space 3%\nin /var\n  of the server",
          sinceMs: Date.UTC(2026, 10, 29, 12, 5),
        },
      ],
      eventList: [
        {
          atMs: Date.UTC(2026, 10, 29, 12, 5),
          kind: "raised",
          key: "disk",
          title: "Disk is almost full",
          durationMs: null,
        },
        {
          atMs: Date.UTC(2026, 10, 29, 12, 12),
          kind: "resolved",
          key: "gap",
          title: "Data gap",
          durationMs: 7 * 60_000,
        },
      ],
    });

    expect(text).toBe(
      [
        "Active problems (1):",
        "- Disk is almost full (since 2026-11-29 12:05 UTC): Free space 3% in /var of the server",
        "Recent events:",
        "12:05 raised: Disk is almost full",
        "12:12 resolved: Data gap (7 min)",
      ].join("\n"),
    );
  });

  it("writes the events from the oldest to the newest whatever order the source gives them in", () => {
    const text = buildProblemsText({
      activeProblemList: [],
      eventList: [
        { atMs: Date.UTC(2026, 10, 29, 12, 12), kind: "resolved", key: "k", title: "Data gap", durationMs: 60_000 },
        { atMs: Date.UTC(2026, 10, 29, 12, 5), kind: "raised", key: "k", title: "Data gap", durationMs: null },
      ],
    });

    expect(text.split("\n").slice(2)).toEqual(["12:05 raised: Data gap", "12:12 resolved: Data gap (1 min)"]);
  });

  it("shows events even when no problem is active", () => {
    const text = buildProblemsText({
      activeProblemList: [],
      eventList: [
        { atMs: Date.UTC(2026, 10, 29, 7, 5), kind: "resolved", key: "gap", title: "Data gap", durationMs: 42_000 },
      ],
    });

    expect(text).toBe("No active problems\nRecent events:\n07:05 resolved: Data gap (42 s)");
  });

  it("shows at most the 10 latest events", () => {
    const eventList = Array.from({ length: 14 }, (_, index) => ({
      atMs: Date.UTC(2026, 10, 29, 10, index),
      kind: "raised" as const,
      key: `k${String(index)}`,
      title: `Problem ${String(index)}`,
      durationMs: null,
    }));
    const lineList = buildProblemsText({ activeProblemList: [], eventList }).split("\n");

    expect(lineList).toHaveLength(12);
    expect(lineList[2]).toBe("10:04 raised: Problem 4");
    expect(lineList[11]).toBe("10:13 raised: Problem 13");
  });

  it("keeps the newest events and drops the oldest when the text is too long", () => {
    const eventList = Array.from({ length: 10 }, (_, index) => ({
      atMs: Date.UTC(2026, 10, 29, 10, index),
      kind: "raised" as const,
      key: `k${String(index)}`,
      title: `E${String(index)}${"x".repeat(400)}`,
      durationMs: null,
    }));
    const text = buildProblemsText({ activeProblemList: [], eventList });

    expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
    expect(text).toContain("raised: E9");
    expect(text).not.toContain("raised: E0");
  });

  it("stays within the length limit", () => {
    const activeProblemList = Array.from({ length: 12 }, (_, index) => ({
      key: `k${String(index)}`,
      title: `Problem ${String(index)}`,
      text: "й".repeat(500),
      sinceMs: Date.UTC(2026, 10, 29, 12, 5),
    }));
    const text = buildProblemsText({ activeProblemList, eventList: [] });

    expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
    expect(text.startsWith("Active problems (12):")).toBe(true);
  });
});
