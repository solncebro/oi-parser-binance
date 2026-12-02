import { describe, expect, it } from "vitest";

import type { ActiveProblem } from "./bot.types.js";
import { expectValidLayout, readMonoLineList, readPlainText } from "./botMarkup.testHelper.js";
import { analyzeCoverage, analyzeLag } from "./coverageAnalysis.js";
import type { CoverageAnalysis } from "./coverageAnalysis.types.js";
import { createSnapshot } from "./snapshotRing.testHelper.js";
import { buildStatusText } from "./statusText.js";
import type { BuildStatusTextArgs } from "./statusText.types.js";

const NOW_MS = Date.UTC(2026, 10, 29, 12, 31, 40);
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const ADDRESS_ONE = "203.0.113.10";
const ADDRESS_TWO = "203.0.113.11";
const FULL_VERSION = "376637790123456789";
const WARNING = "⚠️";
const OK_HEADER_LINE_LIST = ["🟢 *STATUS — OK*", "2026\\-11\\-29 12:31 UTC"];
const DATABASE_DOWN_HEADER_LINE_LIST = ["🟡 *STATUS — DATABASE UNAVAILABLE*", "2026\\-11\\-29 12:31 UTC"];
const MAIN_BODY_LINE_LIST = [
  "*App*",
  "```",
  "Version           37663779",
  "Uptime            1 d 5 h",
  "```",
  "",
  "*Coins*",
  "```",
  "In list           522",
  "Full last minute  522",
  "With gaps, 1 h    0",
  "```",
  "",
  "*Data lag*",
  "```",
  "Median            13 s",
  "Worst             3 min 13 s",
  "```",
  "",
  "*Requests per minute · avg of 10 min*",
  "```",
  "Address 1         2100",
  "Address 2         2100",
  "Total             4200",
  "Peak load         87% of 2400",
  "```",
  "",
  "*Health*",
  "```",
  "Paused addresses  none",
  "Exchange errors   0",
  "Write failures    0",
  "```",
];

function createSymbolList(count: number, leadList: string[]): string[] {
  return [...leadList, ...Array.from({ length: count - leadList.length }, (_, index) => `COIN${String(index)}USDT`)];
}

function analyzeListedLag(lastTimeBySymbol: Record<string, number>): ReturnType<typeof analyzeLag> {
  return analyzeLag({ lastTimeBySymbol, symbolList: Object.keys(lastTimeBySymbol), serverTimeMs: NOW_MS });
}

function createCoverage(overrides: Partial<CoverageAnalysis> = {}): CoverageAnalysis {
  return {
    symbolCount: 522,
    lastMinuteSymbolCount: 522,
    expectedMinuteCount: 60,
    gapSymbolCount: 0,
    unknownSymbolCount: 0,
    totalMissingMinuteCount: 0,
    gapList: [],
    ...overrides,
  };
}

function createProblem(title: string, ageMs: number): ActiveProblem {
  return { key: title, title, text: title, sinceMs: NOW_MS - ageMs };
}

function createStatusArgs(overrides: Partial<BuildStatusTextArgs> = {}): BuildStatusTextArgs {
  const snapshotList = Array.from({ length: 10 }, () =>
    createSnapshot({
      count: 4200,
      countByAddress: { [ADDRESS_ONE]: 2100, [ADDRESS_TWO]: 2100 },
      maxUsedWeightByAddress: { [ADDRESS_ONE]: 2088, [ADDRESS_TWO]: 2050 },
      countByOutcome: { ok: 4200 },
    }),
  );

  return {
    nowMs: NOW_MS,
    appVersion: FULL_VERSION,
    uptimeMs: 29 * HOUR_MS,
    sourceAddressList: [ADDRESS_ONE, ADDRESS_TWO],
    snapshotList,
    symbolCount: 522,
    activeProblemList: [],
    coverage: createCoverage(),
    lag: analyzeListedLag({ AAAUSDT: NOW_MS - 13_000, BBBUSDT: NOW_MS - 193_000, CCCUSDT: NOW_MS - 13_000 }),
    databaseErrorText: null,
    ...overrides,
  };
}

function readStatusMonoLineList(overrides: Partial<BuildStatusTextArgs>): string[] {
  const text = buildStatusText(createStatusArgs(overrides));

  expectValidLayout(text);

  return readMonoLineList(text);
}

describe("status text", () => {
  it("writes the whole answer in the agreed layout when everything is fine", () => {
    const text = buildStatusText(createStatusArgs());

    expect(text).toBe([...OK_HEADER_LINE_LIST, "", ...MAIN_BODY_LINE_LIST].join("\n"));
    expectValidLayout(text);
  });

  it("keeps the main answer within the line widths", () => {
    const text = buildStatusText(createStatusArgs());
    const monoLengthList = readMonoLineList(text).map((line) => Array.from(line).length);
    const plainLengthList = readPlainText(text)
      .split("\n")
      .map((line) => Array.from(line).length);

    expect(Math.max(...monoLengthList)).toBeLessThanOrEqual(30);
    expect(Math.max(...plainLengthList)).toBeLessThanOrEqual(80);
  });

  it("puts the active problems right after the header and points to /problems", () => {
    const text = buildStatusText(
      createStatusArgs({
        activeProblemList: [
          createProblem("Address 203.0.113.10 paused", 5 * MINUTE_MS),
          createProblem("Data lag", 2 * HOUR_MS + 5 * MINUTE_MS),
        ],
      }),
    );

    expect(text).toBe(
      [
        "🔴 *STATUS — 2 PROBLEMS*",
        "2026\\-11\\-29 12:31 UTC",
        "",
        "*Active problems*",
        "• Address 203\\.0\\.113\\.10 paused — 5 min",
        "• Data lag — 2 h 5 min",
        "Details: /problems",
        "",
        ...MAIN_BODY_LINE_LIST,
      ].join("\n"),
    );
    expectValidLayout(text);
  });

  it("writes PROBLEM in the singular for one problem", () => {
    const text = buildStatusText(createStatusArgs({ activeProblemList: [createProblem("Data lag", 42_000)] }));

    expect(text.split("\n")[0]).toBe("🔴 *STATUS — 1 PROBLEM*");
    expect(text).toContain("• Data lag — 42 s");
    expectValidLayout(text);
  });

  it("shows five problems and counts the rest", () => {
    const problemList = Array.from({ length: 7 }, (_, index) => createProblem(`Problem ${String(index)}`, MINUTE_MS));
    const text = buildStatusText(createStatusArgs({ activeProblemList: problemList }));

    expect(text.split("\n")[0]).toBe("🔴 *STATUS — 7 PROBLEMS*");
    expect(text).toContain("• Problem 4 — 1 min\n…and 2 more\nDetails: /problems");
    expect(text).not.toContain("Problem 5");
    expect(text).not.toContain("Problem 6");
    expectValidLayout(text);
  });

  it("cuts the version to 8 characters", () => {
    expect(readStatusMonoLineList({ appVersion: "dev" })).toContain("Version           dev");
    expect(readStatusMonoLineList({ appVersion: "0123456789abcdef" })).toContain("Version           01234567");
  });

  it("writes the uptime in days when it is more than a day", () => {
    expect(readStatusMonoLineList({ uptimeMs: 29 * HOUR_MS + 15 * MINUTE_MS })).toContain("Uptime            1 d 5 h");
    expect(readStatusMonoLineList({ uptimeMs: 3 * HOUR_MS + 42 * MINUTE_MS })).toContain(
      "Uptime            3 h 42 min",
    );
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

    expect(text).toContain("*Requests per minute · avg of 2 min*");
    expect(readMonoLineList(text)).toContain("Address 1         151");
    expect(readMonoLineList(text)).toContain("Total             201");
    expect(readMonoLineList(text)).toContain("Peak load         n/a");
    expectValidLayout(text);
  });

  it("writes the peak load as a rounded percent of the exchange limit", () => {
    const lineList = readStatusMonoLineList({
      snapshotList: [
        createSnapshot({ count: 1, maxUsedWeightByAddress: { [ADDRESS_ONE]: 2102 } }),
        createSnapshot({ count: 1, maxUsedWeightByAddress: { [ADDRESS_ONE]: 2050 } }),
      ],
    });

    expect(lineList).toContain("Peak load         88% of 2400");
  });

  it("names an address that is not in the list after the listed ones", () => {
    const lineList = readStatusMonoLineList({
      sourceAddressList: [ADDRESS_ONE],
      snapshotList: [
        createSnapshot({
          count: 10,
          countByAddress: { [ADDRESS_ONE]: 4, [ADDRESS_TWO]: 6 },
          pausedAddressList: [ADDRESS_TWO],
        }),
      ],
    });

    expect(lineList).toContain("Address 1         4");
    expect(lineList).toContain("Address 2         6");
    expect(lineList).toContain(`Paused addresses  #2 ${WARNING}`);
  });

  it("lists the paused addresses of the latest snapshot, not of the older ones", () => {
    const lineList = readStatusMonoLineList({
      snapshotList: [
        createSnapshot({ count: 1, pausedAddressList: [ADDRESS_ONE] }),
        createSnapshot({ count: 1, pausedAddressList: [ADDRESS_TWO] }),
      ],
    });

    expect(lineList).toContain(`Paused addresses  #2 ${WARNING}`);
  });

  it("lists several paused addresses by their numbers", () => {
    const lineList = readStatusMonoLineList({
      snapshotList: [createSnapshot({ count: 1, pausedAddressList: [ADDRESS_TWO, ADDRESS_ONE] })],
    });

    expect(lineList).toContain(`Paused addresses  #1, #2 ${WARNING}`);
  });

  it("sums the exchange errors without the successful requests, and the write failures", () => {
    const lineList = readStatusMonoLineList({
      snapshotList: [
        createSnapshot({ count: 10, countByOutcome: { ok: 8, rateLimited: 2 }, failureCount: 1 }),
        createSnapshot({ count: 10, countByOutcome: { ok: 9, timeout: 1 }, failureCount: 2 }),
      ],
    });

    expect(lineList).toContain("Paused addresses  none");
    expect(lineList).toContain(`Exchange errors   3 ${WARNING}`);
    expect(lineList).toContain(`Write failures    3 ${WARNING}`);
  });

  it("marks the problem values and leaves the full last minute without a mark", () => {
    const lineList = readStatusMonoLineList({
      coverage: createCoverage({ lastMinuteSymbolCount: 519, gapSymbolCount: 4 }),
      snapshotList: [
        createSnapshot({
          count: 5,
          countByOutcome: { ok: 4, failed: 1 },
          failureCount: 1,
          pausedAddressList: [ADDRESS_ONE],
        }),
      ],
    });

    expect(lineList).toContain("Full last minute  519");
    expect(lineList).toContain(`With gaps, 1 h    4 ${WARNING}`);
    expect(lineList).toContain(`Paused addresses  #1 ${WARNING}`);
    expect(lineList).toContain(`Exchange errors   1 ${WARNING}`);
    expect(lineList).toContain(`Write failures    1 ${WARNING}`);
  });

  it("says so when there are no minute summaries yet", () => {
    const text = buildStatusText(createStatusArgs({ snapshotList: [] }));

    expect(text).toContain("*Requests per minute*\nNo minute summaries yet\n\n*Health*");
    expect(readMonoLineList(text)).toContain("Paused addresses  n/a");
    expect(readMonoLineList(text)).toContain("Exchange errors   n/a");
    expect(readMonoLineList(text)).toContain("Write failures    n/a");
    expectValidLayout(text);
  });

  it("replaces the coverage and the lag with one line when the database does not answer", () => {
    const text = buildStatusText(
      createStatusArgs({ coverage: null, lag: null, databaseErrorText: "connection refused" }),
    );

    expect(text).toBe(
      [
        ...DATABASE_DOWN_HEADER_LINE_LIST,
        "",
        "*App*",
        "```",
        "Version           37663779",
        "Uptime            1 d 5 h",
        "```",
        "",
        "*Coins*",
        "```",
        "In list           522",
        "```",
        `⚠️ Database unavailable: connection refused`,
        "",
        ...MAIN_BODY_LINE_LIST.slice(MAIN_BODY_LINE_LIST.indexOf("*Requests per minute · avg of 10 min*")),
      ].join("\n"),
    );
    expect(text).not.toContain("Data lag");
    expectValidLayout(text);
  });

  it("shows a database unavailable header instead of OK when there are no problems", () => {
    const text = buildStatusText(
      createStatusArgs({ coverage: null, lag: null, databaseErrorText: "connection refused" }),
    );

    expect(text.split("\n").slice(0, 2)).toEqual(["🟡 *STATUS — DATABASE UNAVAILABLE*", "2026\\-11\\-29 12:31 UTC"]);
    expect(text).not.toContain("STATUS — OK");
    expectValidLayout(text);
  });

  it("shows a database unavailable header when only the coverage is missing", () => {
    const text = buildStatusText(createStatusArgs({ coverage: null, lag: null }));

    expect(text.split("\n")[0]).toBe("🟡 *STATUS — DATABASE UNAVAILABLE*");
  });

  it("keeps the problem header when the database does not answer and there are problems", () => {
    const text = buildStatusText(
      createStatusArgs({
        coverage: null,
        lag: null,
        databaseErrorText: "connection refused",
        activeProblemList: [createProblem("Database writes failing", 5 * MINUTE_MS)],
      }),
    );

    expect(text.split("\n")[0]).toBe("🔴 *STATUS — 1 PROBLEM*");
    expect(text).toContain("⚠️ Database unavailable: connection refused");
  });

  it("writes n/a when the database error text is missing but the coverage is too", () => {
    const text = buildStatusText(createStatusArgs({ coverage: null, lag: null }));

    expect(text).toContain("⚠️ Database unavailable: n/a");
    expect(text).not.toContain("Data lag");
    expectValidLayout(text);
  });

  it("keeps an error text with special characters valid", () => {
    const errorText = "a_b*c[d]e(f)g~h>i#j+k-l=m|n{o}p.q!r`s\\t";
    const text = buildStatusText(createStatusArgs({ coverage: null, lag: null, databaseErrorText: errorText }));

    expect(readPlainText(text)).toContain(`Database unavailable: ${errorText}`);
    expectValidLayout(text);
  });

  it("limits a long database error text to 300 characters", () => {
    const text = buildStatusText(
      createStatusArgs({ coverage: null, lag: null, databaseErrorText: `${"x".repeat(400)}\nend` }),
    );

    expect(readPlainText(text)).toContain(`Database unavailable: ${"x".repeat(299)}…`);
    expect(readPlainText(text)).not.toContain("end");
    expectValidLayout(text, { hasFreeText: true });
  });

  it("says that there are no recent rows when the database has none", () => {
    const text = buildStatusText(createStatusArgs({ lag: null }));

    expect(text).toContain("*Data lag*\nNo rows in the last 60 min\n\n*Requests");
    expectValidLayout(text);
  });

  it("says that there is not enough data yet when no minute is expected", () => {
    const coverage = analyzeCoverage({
      minuteCountBySymbol: {},
      lastMinuteSymbolCount: 0,
      symbolList: ["BTCUSDT", "ETHUSDT"],
      expectedMinuteCount: 0,
    });
    const text = buildStatusText(createStatusArgs({ symbolCount: 2, coverage }));

    expect(text).toContain(
      "*Coins*\n```\nIn list           2\n```\nWaiting for the first full minute since the start\n\n*Data lag*",
    );
    expect(text).not.toContain("Full last minute");
    expect(text).not.toContain("With gaps");
    expectValidLayout(text);
  });

  it("builds the coverage from the real analysis of the symbol list", () => {
    const coverage = analyzeCoverage({
      minuteCountBySymbol: { AAAUSDT: 60, BBBUSDT: 50 },
      lastMinuteSymbolCount: 519,
      symbolList: createSymbolList(522, ["AAAUSDT", "BBBUSDT"]),
      expectedMinuteCount: 60,
    });
    const lineList = readStatusMonoLineList({ coverage });

    expect(lineList).toContain("Full last minute  519");
    expect(lineList).toContain(`With gaps, 1 h    ${String(coverage.gapSymbolCount)} ${WARNING}`);
  });
});
