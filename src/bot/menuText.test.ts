import { describe, expect, it } from "vitest";

import { expectValidLayout, readPlainText } from "./botMarkup.testHelper.js";
import { buildMenuText } from "./menuText.js";

const EXPECTED_MENU_TEXT = [
  "*OI parser · reports*",
  "",
  "📋 *Status* — overall state on one screen",
  "🕳 *Gaps* — coins with missing minutes, last hour",
  "⏱ *Lag* — coins that have not updated the longest",
  "⚠️ *Problems* — active problems and recent events",
].join("\n");

const EXPECTED_PLAIN_TEXT = [
  "OI parser · reports",
  "",
  "📋 Status — overall state on one screen",
  "🕳 Gaps — coins with missing minutes, last hour",
  "⏱ Lag — coins that have not updated the longest",
  "⚠️ Problems — active problems and recent events",
].join("\n");

describe("menu text", () => {
  it("is the exact markup of the menu", () => {
    expect(buildMenuText()).toBe(EXPECTED_MENU_TEXT);
  });

  it("is a valid layout", () => {
    expectValidLayout(buildMenuText());
  });

  it("reads as the sample once the markup is removed", () => {
    expect(readPlainText(buildMenuText())).toBe(EXPECTED_PLAIN_TEXT);
  });
});
