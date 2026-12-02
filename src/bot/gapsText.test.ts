import { describe, expect, it } from "vitest";

import { expectValidLayout, readMonoLineList, readPlainText } from "./botMarkup.testHelper.js";
import { analyzeCoverage } from "./coverageAnalysis.js";
import { buildGapsText } from "./gapsText.js";

const NOW_MS = Date.UTC(2026, 11, 1, 15, 33, 40);
const DATE_LINE = "2026\\-12\\-01 15:33 UTC";
const SPECIAL_ERROR_TEXT = "_ * [ ] ( ) ~ > # + - = | { } . ! ` end";
const ESCAPED_SPECIAL_ERROR_TEXT = "\\_ \\* \\[ \\] \\( \\) \\~ \\> \\# \\+ \\- \\= \\| \\{ \\} \\. \\! \\` end";
const LONG_NAME = "ABCDEFGHIJKLMNOPQRS";

function createCoverage(
  minuteCountBySymbol: Record<string, number>,
  expectedMinuteCount = 60,
  symbolList: string[] = Object.keys(minuteCountBySymbol),
): ReturnType<typeof analyzeCoverage> {
  return analyzeCoverage({
    minuteCountBySymbol,
    lastMinuteSymbolCount: symbolList.length,
    symbolList,
    expectedMinuteCount,
  });
}

function createGapMap(count: number, namePrefix: string, minuteCount = 50): Record<string, number> {
  const minuteCountBySymbol: Record<string, number> = {};

  for (let index = 0; index < count; index += 1) {
    minuteCountBySymbol[`${namePrefix}${String(index).padStart(2, "0")}USDT`] = minuteCount;
  }

  return minuteCountBySymbol;
}

function buildText(coverage: ReturnType<typeof analyzeCoverage>, expectedMinuteCount = 60): string {
  return buildGapsText({ nowMs: NOW_MS, expectedMinuteCount, coverage, databaseErrorText: null });
}

describe("gaps text", () => {
  it("writes the header, the summary, the table and the shown line", () => {
    const fullMap = createGapMap(517, "FULL", 60);
    const minuteCountBySymbol = { BTCUSDT: 58, "1000PEPEUSDT": 58, ...fullMap };
    const symbolList = [...Object.keys(minuteCountBySymbol), "NOROW1USDT", "NOROW2USDT", "NOROW3USDT"];
    const text = buildText(createCoverage(minuteCountBySymbol, 60, symbolList));

    expect(text).toBe(
      [
        `🟡 *GAPS — last 60 min*`,
        DATE_LINE,
        "",
        "*Summary*",
        "```",
        "Coins with gaps   5 of 522",
        "Minutes missing   184",
        "No rows at all    3 coins",
        "```",
        "",
        "```",
        "Coin             Have  Missing",
        "1000PEPEUSDT    58/60        2",
        "BTCUSDT         58/60        2",
        "```",
        "",
        "Shown 2 of 2, worst first",
      ].join("\n"),
    );
    expectValidLayout(text);
  });

  it("orders the table from the largest number of missing minutes", () => {
    const text = buildText(createCoverage({ AAAUSDT: 59, BBBUSDT: 40, CCCUSDT: 55 }));

    expect(readMonoLineList(text).slice(-4)).toEqual([
      "Coin             Have  Missing",
      "BBBUSDT         40/60       20",
      "CCCUSDT         55/60        5",
      "AAAUSDT         59/60        1",
    ]);
  });

  it("uses the singular for one coin and one minute and omits the line without rows", () => {
    const text = buildText(createCoverage({ BTCUSDT: 59 }));

    expect(readMonoLineList(text)).toEqual([
      "Coins with gaps   1 of 1",
      "Minutes missing   1",
      "Coin             Have  Missing",
      "BTCUSDT         59/60        1",
    ]);
    expect(text).not.toContain("No rows at all");
    expectValidLayout(text);
  });

  it("uses the singular for one coin without rows", () => {
    const text = buildText(createCoverage({ BTCUSDT: 58 }, 60, ["BTCUSDT", "ETHUSDT"]));

    expect(readMonoLineList(text).slice(0, 3)).toEqual([
      "Coins with gaps   2 of 2",
      "Minutes missing   62",
      "No rows at all    1 coin",
    ]);
  });

  it("writes the shorter window after a recent start", () => {
    const text = buildText(createCoverage({ BTCUSDT: 30 }, 37), 37);

    expect(text).toBe(
      [
        "🟡 *GAPS — last 37 min \\(since the start\\)*",
        DATE_LINE,
        "",
        "*Summary*",
        "```",
        "Coins with gaps   1 of 1",
        "Minutes missing   7",
        "```",
        "",
        "```",
        "Coin             Have  Missing",
        "BTCUSDT         30/37        7",
        "```",
        "",
        "Shown 1 of 1, worst first",
      ].join("\n"),
    );
    expectValidLayout(text);
  });

  it("shows only 20 rows but counts every coin in the summary", () => {
    const text = buildText(createCoverage(createGapMap(25, "COIN")));
    const monoLineList = readMonoLineList(text);

    expect(monoLineList.slice(0, 2)).toEqual(["Coins with gaps   25 of 25", "Minutes missing   250"]);
    expect(monoLineList).toHaveLength(2 + 1 + 20);
    expect(monoLineList[3]).toBe("COIN00USDT      50/60       10");
    expect(monoLineList[22]).toBe("COIN19USDT      50/60       10");
    expect(text.endsWith("Shown 20 of 25, worst first")).toBe(true);
    expectValidLayout(text);
  });

  it("keeps non-Latin coin names as they are", () => {
    const text = buildText(createCoverage({ 币安人生USDT: 50, 我踏马来了USDT: 58, BTCUSDT: 60 }));

    expect(readMonoLineList(text)).toContain("币安人生USDT    50/60       10");
    expect(readMonoLineList(text)).toContain("我踏马来了USDT  58/60        2");
    expectValidLayout(text);
  });

  it("puts a name longer than the column on its own wide line", () => {
    const text = buildText(createCoverage({ [LONG_NAME]: 50, BTCUSDT: 55 }));
    const longLineList = readMonoLineList(text).filter((line) => line.length > 30);

    expect(longLineList).toEqual([`${LONG_NAME} 50/60       10`]);
    expectValidLayout(text, { allowedLongMonoLineCount: 1 });
  });

  it("says that nothing is missing when there are no gaps", () => {
    const text = buildText(createCoverage(createGapMap(522, "FULL", 60)));

    expect(text).toBe(
      ["🟢 *GAPS — last 60 min*", DATE_LINE, "", "No gaps: all 522 coins have all 60 minutes\\."].join("\n"),
    );
    expectValidLayout(text);
  });

  it("says that there is not enough data before the first full minute", () => {
    const coverage = createCoverage({}, 0, ["BTCUSDT"]);
    const text = buildText(coverage, 0);

    expect(text).toBe(
      [
        "⏳ *GAPS — last 60 min*",
        DATE_LINE,
        "",
        "Not enough data yet: the first full minute since the start has not ended\\.",
      ].join("\n"),
    );
    expectValidLayout(text);
  });

  it("writes only the database line when the database is unavailable", () => {
    const text = buildGapsText({
      nowMs: NOW_MS,
      expectedMinuteCount: 0,
      coverage: null,
      databaseErrorText: "connection refused",
    });

    expect(text).toBe(["⚠️ *GAPS*", DATE_LINE, "", "Database unavailable: connection refused"].join("\n"));
    expectValidLayout(text, { hasFreeText: true });
  });

  it("escapes every reserved character of the database error", () => {
    const text = buildGapsText({
      nowMs: NOW_MS,
      expectedMinuteCount: 60,
      coverage: createCoverage({ BTCUSDT: 59 }),
      databaseErrorText: SPECIAL_ERROR_TEXT,
    });

    expect(text).toBe(["⚠️ *GAPS*", DATE_LINE, "", `Database unavailable: ${ESCAPED_SPECIAL_ERROR_TEXT}`].join("\n"));
    expect(readPlainText(text)).toContain(`Database unavailable: ${SPECIAL_ERROR_TEXT}`);
    expectValidLayout(text, { hasFreeText: true });
  });

  it("says n/a when the coverage is missing and no error text is given", () => {
    const text = buildGapsText({ nowMs: NOW_MS, expectedMinuteCount: 60, coverage: null, databaseErrorText: null });

    expect(text).toBe(["⚠️ *GAPS*", DATE_LINE, "", "Database unavailable: n/a"].join("\n"));
  });

  it("cuts a database error longer than 300 characters", () => {
    const text = buildGapsText({
      nowMs: NOW_MS,
      expectedMinuteCount: 60,
      coverage: null,
      databaseErrorText: "x".repeat(400),
    });
    const errorLine = readPlainText(text).split("\n").pop() ?? "";

    expect(errorLine).toBe(`Database unavailable: ${"x".repeat(299)}…`);
    expectValidLayout(text, { hasFreeText: true });
  });

  it("stays within the length limit by showing fewer rows", () => {
    const minuteCountBySymbol: Record<string, number> = {};

    for (let index = 0; index < 20; index += 1) {
      minuteCountBySymbol[`${"Я".repeat(158)}${String(index).padStart(2, "0")}`] = 50;
    }

    const text = buildText(createCoverage(minuteCountBySymbol));
    const rowCount = readMonoLineList(text).length - 3;

    expect(text.length).toBeLessThanOrEqual(3500);
    expect(text.length).toBeGreaterThan(3000);
    expect(rowCount).toBeGreaterThan(0);
    expect(rowCount).toBeLessThan(20);
    expect(text.endsWith(`Shown ${String(rowCount)} of 20, worst first`)).toBe(true);
    expectValidLayout(text, { allowedLongMonoLineCount: 20 });
  });
});
