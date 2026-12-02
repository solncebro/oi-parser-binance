import { repairMarkdownV2, stripMarkdownV2 } from "@solncebro/telegram-engine";
import { describe, expect, it } from "vitest";

import {
  COIN_COLUMN_WIDTH,
  FREE_TEXT_LIMIT,
  LABEL_COLUMN_WIDTH,
  MAX_TEXT_LENGTH,
  WARNING_MARK,
  bold,
  buildCoinLine,
  buildHeaderLineList,
  buildKeyValueLine,
  buildMonoBlock,
  buildQuoteBlock,
  escapeText,
  fitText,
  italic,
  joinSectionList,
  limitFreeText,
  measureDisplayWidth,
} from "./botMarkup.js";
import { expectValidLayout, readMonoLineList, readPlainText } from "./botMarkup.testHelper.js";

const ALL_SPECIAL_TEXT = "_ * [ ] ( ) ~ > # + - = | { } . ! ` \\ end";
const FENCE = "```";

describe("bot markup constants", () => {
  it("exposes the layout limits", () => {
    expect(MAX_TEXT_LENGTH).toBe(3500);
    expect(LABEL_COLUMN_WIDTH).toBe(18);
    expect(COIN_COLUMN_WIDTH).toBe(16);
    expect(FREE_TEXT_LIMIT).toBe(300);
    expect(WARNING_MARK).toBe("⚠️");
  });
});

describe("bot markup text functions", () => {
  it("escapes reserved characters and numbers", () => {
    expect(escapeText("2026-12-01 15:33 UTC")).toBe("2026\\-12\\-01 15:33 UTC");
    expect(escapeText(1.5)).toBe("1\\.5");
  });

  it("wraps bold text once escaped", () => {
    expect(bold("STATUS — OK")).toBe("*STATUS — OK*");
    expect(bold("a.b")).toBe("*a\\.b*");
    expect(bold(7)).toBe("*7*");
  });

  it("wraps italic text once escaped", () => {
    expect(italic("a.b")).toBe("_a\\.b_");
  });

  it("builds a mono block with a fence on both sides", () => {
    expect(buildMonoBlock(["Version           8f94e24a", "Uptime            2 h"])).toBe(
      `${FENCE}\nVersion           8f94e24a\nUptime            2 h\n${FENCE}`,
    );
  });

  it("escapes only the backslash and the backtick inside a mono block", () => {
    expect(buildMonoBlock(["a.b-c (d) > e", "x\\y`z"])).toBe(`${FENCE}\na.b-c (d) > e\nx\\\\y\\\`z\n${FENCE}`);
  });

  it("prefixes every quote line and escapes it", () => {
    expect(buildQuoteBlock(["one.", "two-three"])).toBe(">one\\.\n>two\\-three");
  });

  it("pads a label to the label column", () => {
    expect(buildKeyValueLine("Version", "8f94e24a")).toBe(`${"Version".padEnd(18)}8f94e24a`);
    expect(buildKeyValueLine("Symbols", 517)).toBe(`${"Symbols".padEnd(18)}517`);
  });

  it("pads a short symbol to the coin column", () => {
    expect(buildCoinLine("BTCUSDT", "5 min")).toBe(`${"BTCUSDT".padEnd(16)}5 min`);
  });

  it("separates a long symbol by one space", () => {
    expect(buildCoinLine("1000SHIBUSDT_LONGNAME", "5 min")).toBe("1000SHIBUSDT_LONGNAME 5 min");
    expect(buildCoinLine("A".repeat(16), "x")).toBe(`${"A".repeat(16)} x`);
  });

  it("pads a non-Latin symbol by its display width", () => {
    const line = buildCoinLine("币安人生USDT", "x");

    expect(line).toBe(`币安人生USDT${" ".repeat(4)}x`);
    expect(measureDisplayWidth(line.slice(0, line.length - 1))).toBe(COIN_COLUMN_WIDTH);
  });

  it("keeps one space after a name as wide as the column or wider", () => {
    expect(buildCoinLine("A".repeat(19), "x")).toBe(`${"A".repeat(19)} x`);
    expect(buildCoinLine("币".repeat(8), "x")).toBe(`${"币".repeat(8)} x`);
  });

  it("builds a two line header", () => {
    const lineList = buildHeaderLineList({ icon: "🟢", title: "STATUS — OK", nowMs: Date.UTC(2026, 11, 1, 15, 33) });

    expect(lineList).toEqual(["🟢 *STATUS — OK*", "2026\\-12\\-01 15:33 UTC"]);
  });

  it("joins non-empty sections through an empty line", () => {
    expect(joinSectionList(["a", "", "b", "c"])).toBe("a\n\nb\n\nc");
    expect(joinSectionList([])).toBe("");
  });
});

describe("bot markup reserved characters", () => {
  it("keeps every producer valid for Telegram and readable back", () => {
    const producedList = [
      escapeText(ALL_SPECIAL_TEXT),
      bold(ALL_SPECIAL_TEXT),
      italic(ALL_SPECIAL_TEXT),
      buildQuoteBlock([ALL_SPECIAL_TEXT]),
      buildMonoBlock([ALL_SPECIAL_TEXT]),
    ];

    for (const produced of producedList) {
      expect(repairMarkdownV2(produced).repairList).toEqual([]);
    }

    expect(stripMarkdownV2(escapeText(ALL_SPECIAL_TEXT))).toBe(ALL_SPECIAL_TEXT);
    expect(stripMarkdownV2(bold(ALL_SPECIAL_TEXT))).toBe(ALL_SPECIAL_TEXT);
    expect(stripMarkdownV2(italic(ALL_SPECIAL_TEXT))).toBe(ALL_SPECIAL_TEXT);
    expect(stripMarkdownV2(buildQuoteBlock([ALL_SPECIAL_TEXT]))).toBe(ALL_SPECIAL_TEXT);
    expect(readMonoLineList(buildMonoBlock([ALL_SPECIAL_TEXT]))).toEqual([ALL_SPECIAL_TEXT]);
  });
});

describe("limitFreeText", () => {
  it("collapses a multi-line text into one line", () => {
    expect(limitFreeText("  first\nsecond\r\n\tthird   fourth \n")).toBe("first second third fourth");
  });

  it("keeps a text exactly at the limit", () => {
    const text = "a".repeat(FREE_TEXT_LIMIT);

    expect(limitFreeText(text)).toBe(text);
  });

  it("cuts a text over the limit and adds an ellipsis", () => {
    const result = limitFreeText("a".repeat(FREE_TEXT_LIMIT + 1));

    expect(result).toBe(`${"a".repeat(FREE_TEXT_LIMIT - 1)}…`);
    expect(result.length).toBe(FREE_TEXT_LIMIT);
  });
});

describe("fitText", () => {
  it("reduces the shown count until the text fits", () => {
    const buildText = (shownCount: number): string => "x".repeat(shownCount * 1000);

    expect(fitText(buildText, 10)).toBe("x".repeat(3000));
  });

  it("keeps the first text when it already fits", () => {
    expect(fitText((shownCount) => `shown ${String(shownCount)}`, 5)).toBe("shown 5");
  });

  it("returns the text unchanged when it is too long even with nothing shown", () => {
    const longText = "y".repeat(MAX_TEXT_LENGTH + 100);

    expect(fitText(() => longText, 3)).toBe(longText);
  });
});

describe("expectValidLayout", () => {
  const validText = [
    buildHeaderLineList({ icon: "🟢", title: "STATUS — OK", nowMs: Date.UTC(2026, 11, 1, 15, 33) }).join("\n"),
    buildMonoBlock([buildKeyValueLine("Version", "8f94e24a")]),
  ].join("\n\n");

  it("accepts a correct text", () => {
    expect(() => {
      expectValidLayout(validText);
    }).not.toThrow();
  });

  it("rejects an unescaped reserved character", () => {
    expect(() => {
      expectValidLayout("price 1.5");
    }).toThrow();
  });

  it("rejects a mono line that is too long, unless allowed", () => {
    const longMonoText = buildMonoBlock(["a".repeat(31)]);

    expect(() => {
      expectValidLayout(longMonoText);
    }).toThrow();
    expect(() => {
      expectValidLayout(longMonoText, { allowedLongMonoLineCount: 1 });
    }).not.toThrow();
  });

  it("rejects a long plain line, unless free text is declared", () => {
    const longPlainText = "a".repeat(81);

    expect(() => {
      expectValidLayout(longPlainText);
    }).toThrow();
    expect(() => {
      expectValidLayout(longPlainText, { hasFreeText: true });
    }).not.toThrow();
  });

  it("rejects a text over the total length limit", () => {
    expect(() => {
      expectValidLayout("a ".repeat(MAX_TEXT_LENGTH), { hasFreeText: true });
    }).toThrow();
  });

  it("reads mono lines and plain text", () => {
    expect(readMonoLineList(validText)).toEqual([buildKeyValueLine("Version", "8f94e24a")]);
    expect(readPlainText(validText)).toContain("STATUS — OK");
    expect(readPlainText(validText)).toContain("2026-12-01 15:33 UTC");
  });
});

describe("measureDisplayWidth", () => {
  it("counts one cell for every Latin character", () => {
    expect(measureDisplayWidth("BTCUSDT")).toBe(7);
  });

  it("counts two cells for every wide character", () => {
    expect(measureDisplayWidth("币安人生USDT")).toBe(12);
    expect(measureDisplayWidth("我踏马来了USDT")).toBe(14);
  });

  it("counts the variation selector as zero cells", () => {
    expect(measureDisplayWidth("37 ⚠️")).toBe(4);
  });

  it("counts an empty text as zero cells", () => {
    expect(measureDisplayWidth("")).toBe(0);
  });

  it("counts a character outside the basic plane as one code point", () => {
    expect(measureDisplayWidth("\u{20000}A")).toBe(3);
  });
});
