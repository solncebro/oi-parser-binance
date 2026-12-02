import { describe, expect, it } from "vitest";

import { expectValidLayout, readMonoLineList, readPlainText } from "./botMarkup.testHelper.js";
import { analyzeLag } from "./coverageAnalysis.js";
import { buildLagText } from "./lagText.js";

const NOW_MS = Date.UTC(2026, 11, 1, 15, 33, 40);
const DATE_LINE = "2026\\-12\\-01 15:33 UTC";
const SPECIAL_ERROR_TEXT = "_ * [ ] ( ) ~ > # + - = | { } . ! ` end";
const ESCAPED_SPECIAL_ERROR_TEXT = "\\_ \\* \\[ \\] \\( \\) \\~ \\> \\# \\+ \\- \\= \\| \\{ \\} \\. \\! \\` end";
const FOOTER_LINE_LIST = [
  "_Quiet coins lag normally\\._",
  "_A row appears only when the exchange updates the value\\._",
];
const LONG_NAME = "ABCDEFGHIJKLMNOPQRS";

function analyzeListedLag(lastTimeBySymbol: Record<string, number>): ReturnType<typeof analyzeLag> {
  return analyzeLag({ lastTimeBySymbol, symbolList: Object.keys(lastTimeBySymbol), serverTimeMs: NOW_MS });
}

function buildText(lastTimeBySymbol: Record<string, number>): string {
  return buildLagText({ nowMs: NOW_MS, lag: analyzeListedLag(lastTimeBySymbol), databaseErrorText: null });
}

function createLagMap(count: number, namePrefix: string): Record<string, number> {
  const lastTimeBySymbol: Record<string, number> = {};

  for (let index = 1; index <= count; index += 1) {
    lastTimeBySymbol[`${namePrefix}${String(index).padStart(2, "0")}USDT`] = NOW_MS - index * 1000;
  }

  return lastTimeBySymbol;
}

describe("lag text", () => {
  it("writes the header, the summary, the table, the shown line and the explanation", () => {
    const text = buildText({
      XYZUSDT: NOW_MS - 425_000,
      ABCUSDT: NOW_MS - 372_000,
      AAAUSDT: NOW_MS - 42_000,
      BBBUSDT: NOW_MS - 42_000,
      CCCUSDT: NOW_MS - 42_000,
    });

    expect(text).toBe(
      [
        "⏱ *LAG — age of the newest row*",
        DATE_LINE,
        "",
        "*Summary*",
        "```",
        "Median            42 s",
        "Worst             7 min 5 s",
        "Behind > 5 min    2 of 5",
        "```",
        "",
        "```",
        "Coin            Row age",
        "XYZUSDT         7 min 5 s",
        "ABCUSDT         6 min 12 s",
        "AAAUSDT         42 s",
        "BBBUSDT         42 s",
        "CCCUSDT         42 s",
        "```",
        "",
        "Shown 5 of 5, worst first",
        "",
        FOOTER_LINE_LIST.join("\n"),
      ].join("\n"),
    );
    expectValidLayout(text);
  });

  it("writes the median, the worst lag and the count behind from the largest lag", () => {
    const text = buildText({
      AAAUSDT: NOW_MS - 13_000,
      BBBUSDT: NOW_MS - 193_000,
      CCCUSDT: NOW_MS - 400_000,
    });

    expect(readMonoLineList(text)).toEqual([
      "Median            3 min 13 s",
      "Worst             6 min 40 s",
      "Behind > 5 min    1 of 3",
      "Coin            Row age",
      "CCCUSDT         6 min 40 s",
      "BBBUSDT         3 min 13 s",
      "AAAUSDT         13 s",
    ]);
    expectValidLayout(text);
  });

  it("shows only 15 coins", () => {
    const text = buildText(createLagMap(25, "COIN"));
    const monoLineList = readMonoLineList(text);

    expect(monoLineList).toHaveLength(3 + 1 + 15);
    expect(monoLineList[4]).toBe("COIN25USDT      25 s");
    expect(monoLineList[18]).toBe("COIN11USDT      11 s");
    expect(text).toContain("\nShown 15 of 25, worst first\n");
    expectValidLayout(text);
  });

  it("keeps non-Latin coin names as they are", () => {
    const text = buildText({ 币安人生USDT: NOW_MS - 61_000, 我踏马来了USDT: NOW_MS - 5000 });

    expect(readMonoLineList(text)).toContain("币安人生USDT    1 min 1 s");
    expect(readMonoLineList(text)).toContain("我踏马来了USDT  5 s");
    expectValidLayout(text);
  });

  it("puts a name longer than the column on its own wide line", () => {
    const text = buildText({ [LONG_NAME]: NOW_MS - 612_000, BTCUSDT: NOW_MS - 5000 });
    const longLineList = readMonoLineList(text).filter((line) => line.length > 30);

    expect(longLineList).toEqual([`${LONG_NAME} 10 min 12 s`]);
    expectValidLayout(text, { allowedLongMonoLineCount: 1 });
  });

  it("says so when there are no recent rows", () => {
    const text = buildLagText({ nowMs: NOW_MS, lag: null, databaseErrorText: null });

    expect(text).toBe(["⚠️ *LAG — age of the newest row*", DATE_LINE, "", "No rows in the last 60 min"].join("\n"));
    expectValidLayout(text);
  });

  it("writes only the database line when the database is unavailable", () => {
    const text = buildLagText({ nowMs: NOW_MS, lag: null, databaseErrorText: "timeout" });

    expect(text).toBe(["⚠️ *LAG*", DATE_LINE, "", "Database unavailable: timeout"].join("\n"));
    expectValidLayout(text, { hasFreeText: true });
  });

  it("escapes every reserved character of the database error", () => {
    const text = buildLagText({
      nowMs: NOW_MS,
      lag: analyzeListedLag({ BTCUSDT: NOW_MS - 5000 }),
      databaseErrorText: SPECIAL_ERROR_TEXT,
    });

    expect(text).toBe(["⚠️ *LAG*", DATE_LINE, "", `Database unavailable: ${ESCAPED_SPECIAL_ERROR_TEXT}`].join("\n"));
    expect(readPlainText(text)).toContain(`Database unavailable: ${SPECIAL_ERROR_TEXT}`);
    expectValidLayout(text, { hasFreeText: true });
  });

  it("cuts a database error longer than 300 characters", () => {
    const text = buildLagText({ nowMs: NOW_MS, lag: null, databaseErrorText: "x".repeat(400) });
    const errorLine = readPlainText(text).split("\n").pop() ?? "";

    expect(errorLine).toBe(`Database unavailable: ${"x".repeat(299)}…`);
    expectValidLayout(text, { hasFreeText: true });
  });

  it("stays within the length limit and keeps the summary and the explanation", () => {
    const lastTimeBySymbol: Record<string, number> = {};

    for (let index = 0; index < 15; index += 1) {
      lastTimeBySymbol[`${"Я".repeat(300)}${String(index).padStart(2, "0")}`] = NOW_MS - (index + 1) * 1000;
    }

    const text = buildText(lastTimeBySymbol);
    const rowCount = readMonoLineList(text).length - 4;

    expect(text.length).toBeLessThanOrEqual(3500);
    expect(text.length).toBeGreaterThan(3000);
    expect(rowCount).toBeGreaterThan(0);
    expect(rowCount).toBeLessThan(15);
    expect(readMonoLineList(text)[0]).toBe("Median            8 s");
    expect(text).toContain(`\nShown ${String(rowCount)} of 15, worst first\n`);
    expect(text.endsWith(FOOTER_LINE_LIST.join("\n"))).toBe(true);
    expectValidLayout(text, { allowedLongMonoLineCount: 15 });
  });
});
