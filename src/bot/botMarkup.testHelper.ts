import { repairMarkdownV2, stripMarkdownV2 } from "@solncebro/telegram-engine";
import { expect } from "vitest";

import { FIXED_LINE_WIDTH, MAX_TEXT_LENGTH, MONO_LINE_WIDTH, measureDisplayWidth } from "./botMarkup.js";
import type { LayoutExpectation, MonoSplit } from "./botMarkup.testHelper.types.js";

const MONO_FENCE = "```";
const MONO_ESCAPE_PATTERN = /\\([\\`])/g;

function readLineLength(line: string): number {
  return Array.from(line).length;
}

function splitByMonoBlock(text: string): MonoSplit {
  const monoLineList: string[] = [];
  const outsideLineList: string[] = [];
  let isInsideMono = false;

  for (const line of text.split("\n")) {
    if (line === MONO_FENCE) {
      isInsideMono = !isInsideMono;
    } else if (isInsideMono) {
      monoLineList.push(line);
    } else {
      outsideLineList.push(line);
    }
  }

  return { monoLineList, outsideLineList };
}

function readMonoLineList(text: string): string[] {
  return splitByMonoBlock(text).monoLineList.map((line) => line.replace(MONO_ESCAPE_PATTERN, "$1"));
}

function readPlainText(text: string): string {
  return stripMarkdownV2(text);
}

function readOutsideLineList(text: string): string[] {
  return readPlainText(splitByMonoBlock(text).outsideLineList.join("\n")).split("\n");
}

function expectValidLayout(text: string, expectation: LayoutExpectation = {}): void {
  const allowedLongMonoLineCount = expectation.allowedLongMonoLineCount ?? 0;
  const longMonoLineList = readMonoLineList(text).filter((line) => measureDisplayWidth(line) > MONO_LINE_WIDTH);

  expect(repairMarkdownV2(text).repairList).toEqual([]);
  expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
  expect(longMonoLineList.length).toBeLessThanOrEqual(allowedLongMonoLineCount);

  if (expectation.hasFreeText !== true) {
    const longLineList = readOutsideLineList(text).filter((line) => readLineLength(line) > FIXED_LINE_WIDTH);

    expect(longLineList).toEqual([]);
  }
}

export { expectValidLayout, readMonoLineList, readPlainText };
