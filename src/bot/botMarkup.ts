import { escapeMarkdownV2Text, markdownV2Builder } from "@solncebro/telegram-engine";

import { formatUtcDateTime } from "./botFormat.js";
import type { CodePointRange, HeaderArgs } from "./botMarkup.types.js";

const MAX_TEXT_LENGTH = 3500;
const MONO_LINE_WIDTH = 30;
const FIXED_LINE_WIDTH = 80;
const LABEL_COLUMN_WIDTH = 18;
const COIN_COLUMN_WIDTH = 16;
const FREE_TEXT_LIMIT = 300;
const WARNING_MARK = "⚠️";
const MONO_FENCE = "```";
const ELLIPSIS = "…";
const WHITESPACE_PATTERN = /\s+/g;
const MONO_SPECIAL_PATTERN = /[\\`]/g;
const VARIATION_SELECTOR_CODE_POINT = 0xfe0f;
const WIDE_CELL_COUNT = 2;
const WIDE_CODE_POINT_RANGE_LIST: CodePointRange[] = [
  { from: 0x1100, to: 0x115f },
  { from: 0x2e80, to: 0x303e },
  { from: 0x3041, to: 0x33ff },
  { from: 0x3400, to: 0x4dbf },
  { from: 0x4e00, to: 0x9fff },
  { from: 0xa000, to: 0xa4cf },
  { from: 0xac00, to: 0xd7a3 },
  { from: 0xf900, to: 0xfaff },
  { from: 0xfe30, to: 0xfe4f },
  { from: 0xff00, to: 0xff60 },
  { from: 0xffe0, to: 0xffe6 },
  { from: 0x20000, to: 0x3fffd },
];

function escapeText(text: string | number): string {
  return escapeMarkdownV2Text(text);
}

function bold(text: string | number): string {
  return markdownV2Builder.bold(text);
}

function italic(text: string | number): string {
  return markdownV2Builder.italic(text);
}

function escapeMonoLine(line: string): string {
  return line.replace(MONO_SPECIAL_PATTERN, (character) => `\\${character}`);
}

function buildMonoBlock(lineList: string[]): string {
  return `${MONO_FENCE}\n${lineList.map(escapeMonoLine).join("\n")}\n${MONO_FENCE}`;
}

function buildQuoteBlock(lineList: string[]): string {
  return lineList.map((line) => `>${escapeText(line)}`).join("\n");
}

function buildKeyValueLine(label: string, value: string | number): string {
  return label.padEnd(LABEL_COLUMN_WIDTH) + String(value);
}

function measureCodePointWidth(codePoint: number): number {
  if (codePoint === VARIATION_SELECTOR_CODE_POINT) {
    return 0;
  }

  const isWide = WIDE_CODE_POINT_RANGE_LIST.some((range) => codePoint >= range.from && codePoint <= range.to);

  return isWide ? WIDE_CELL_COUNT : 1;
}

function measureDisplayWidth(text: string): number {
  return Array.from(text).reduce((sum, character) => sum + measureCodePointWidth(character.codePointAt(0) ?? 0), 0);
}

function buildCoinLine(symbol: string, columnText: string): string {
  return symbol + " ".repeat(Math.max(1, COIN_COLUMN_WIDTH - measureDisplayWidth(symbol))) + columnText;
}

function buildHeaderLineList(args: HeaderArgs): string[] {
  return [`${args.icon} ${bold(args.title)}`, escapeText(formatUtcDateTime(args.nowMs))];
}

function limitFreeText(text: string): string {
  const singleLineText = text.replace(WHITESPACE_PATTERN, " ").trim();

  if (singleLineText.length <= FREE_TEXT_LIMIT) {
    return singleLineText;
  }

  return `${singleLineText.slice(0, FREE_TEXT_LIMIT - 1)}${ELLIPSIS}`;
}

function joinSectionList(sectionList: string[]): string {
  return sectionList.filter((section) => section.length > 0).join("\n\n");
}

function fitText(buildText: (shownCount: number) => string, maxShownCount: number): string {
  let shownCount = maxShownCount;
  let text = buildText(shownCount);

  while (text.length > MAX_TEXT_LENGTH && shownCount > 0) {
    shownCount -= 1;
    text = buildText(shownCount);
  }

  return text;
}

export {
  COIN_COLUMN_WIDTH,
  FIXED_LINE_WIDTH,
  FREE_TEXT_LIMIT,
  LABEL_COLUMN_WIDTH,
  MAX_TEXT_LENGTH,
  MONO_LINE_WIDTH,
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
};
