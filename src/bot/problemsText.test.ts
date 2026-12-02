import { describe, expect, it } from "vitest";

import type { ActiveProblem, ProblemEvent } from "./bot.types.js";
import { MAX_TEXT_LENGTH } from "./botMarkup.js";
import { expectValidLayout, readPlainText } from "./botMarkup.testHelper.js";
import { buildProblemsText } from "./problemsText.js";

const NOW_MS = Date.UTC(2026, 11, 1, 15, 33);

function createProblem(overrides: Partial<ActiveProblem> = {}): ActiveProblem {
  return {
    key: "address:51.79.226.16",
    title: "Address 51.79.226.16 paused",
    text: "Address 51.79.226.16 paused: rateLimited until 14:07 UTC.",
    sinceMs: Date.UTC(2026, 11, 1, 14, 2),
    ...overrides,
  };
}

function createEvent(overrides: Partial<ProblemEvent> = {}): ProblemEvent {
  return {
    atMs: Date.UTC(2026, 11, 1, 15, 17),
    kind: "raised",
    key: "exchange-silent",
    title: "Exchange silent",
    durationMs: null,
    ...overrides,
  };
}

describe("problems text", () => {
  it("builds the whole text for one problem and three events", () => {
    const text = buildProblemsText({
      nowMs: NOW_MS,
      activeProblemList: [createProblem()],
      eventList: [
        createEvent({ atMs: Date.UTC(2026, 11, 1, 14, 2), key: "address", title: "Address 51.79.226.16 paused" }),
        createEvent({ atMs: Date.UTC(2026, 11, 1, 15, 20), kind: "resolved", durationMs: 3 * 60_000 }),
        createEvent(),
      ],
    });

    expect(text).toBe(
      [
        "🔴 *PROBLEMS — 1 active*",
        "2026\\-12\\-01 15:33 UTC",
        "",
        "*1\\. Address 51\\.79\\.226\\.16 paused*",
        ">since 12\\-01 14:02 UTC · 1 h 31 min",
        ">Address 51\\.79\\.226\\.16 paused: rateLimited until 14:07 UTC\\.",
        "",
        "*Recent events*",
        "12\\-01 15:20 ✅ Exchange silent — resolved, lasted 3 min",
        "12\\-01 15:17 🔴 Exchange silent — raised",
        "12\\-01 14:02 🔴 Address 51\\.79\\.226\\.16 paused — raised",
      ].join("\n"),
    );
    expectValidLayout(text);
  });

  it("shows events and the none-active header when no problem is active", () => {
    const text = buildProblemsText({
      nowMs: NOW_MS,
      activeProblemList: [],
      eventList: [createEvent({ atMs: Date.UTC(2026, 11, 1, 7, 5), kind: "resolved", durationMs: 42_000 })],
    });

    expect(text).toBe(
      [
        "🟢 *PROBLEMS — none active*",
        "2026\\-12\\-01 15:33 UTC",
        "",
        "*Recent events*",
        "12\\-01 07:05 ✅ Exchange silent — resolved, lasted 42 s",
      ].join("\n"),
    );
    expectValidLayout(text);
  });

  it("says there are no events when there are neither problems nor events", () => {
    const text = buildProblemsText({ nowMs: NOW_MS, activeProblemList: [], eventList: [] });

    expect(text).toBe(
      [
        "🟢 *PROBLEMS — none active*",
        "2026\\-12\\-01 15:33 UTC",
        "",
        "*Recent events*",
        "No events since the start\\.",
      ].join("\n"),
    );
    expectValidLayout(text);
  });

  it("writes every active problem as its own section in the given order", () => {
    const text = buildProblemsText({
      nowMs: NOW_MS,
      activeProblemList: [
        createProblem({ key: "a", title: "Disk is almost full", text: "Free space 3%" }),
        createProblem({ key: "b", title: "Data gap", text: "No rows" }),
      ],
      eventList: [],
    });
    const sectionList = text.split("\n\n");

    expect(sectionList[0]).toContain("PROBLEMS — 2 active");
    expect(sectionList[1]).toBe(
      ["*1\\. Disk is almost full*", ">since 12\\-01 14:02 UTC · 1 h 31 min", ">Free space 3%"].join("\n"),
    );
    expect(sectionList[2]).toBe(["*2\\. Data gap*", ">since 12\\-01 14:02 UTC · 1 h 31 min", ">No rows"].join("\n"));
    expect(sectionList).toHaveLength(4);
    expectValidLayout(text);
  });

  it("writes the problem text on one line", () => {
    const text = buildProblemsText({
      nowMs: NOW_MS,
      activeProblemList: [createProblem({ text: "Free space 3%\nin /var\n  of the server" })],
      eventList: [],
    });

    expect(text).toContain(">Free space 3% in /var of the server");
    expect(readPlainText(text)).toContain("Free space 3% in /var of the server");
    expectValidLayout(text);
  });

  it("escapes special characters in the problem text and the title", () => {
    const specialText = "_ * [ ] ( ) ~ > # + - = | { } . ! `";
    const text = buildProblemsText({
      nowMs: NOW_MS,
      activeProblemList: [createProblem({ title: "Odd_title (x)", text: specialText })],
      eventList: [createEvent({ title: "Odd_title (x)" })],
    });

    expect(text).toContain("*1\\. Odd\\_title \\(x\\)*");
    expect(text).toContain(">\\_ \\* \\[ \\] \\( \\) \\~ \\> \\# \\+ \\- \\= \\| \\{ \\} \\. \\! \\`");
    expect(text).toContain("12\\-01 15:17 🔴 Odd\\_title \\(x\\) — raised");
    expect(readPlainText(text)).toContain(specialText);
    expectValidLayout(text, { hasFreeText: true });
  });

  it("cuts a problem text longer than 300 characters with an ellipsis", () => {
    const text = buildProblemsText({
      nowMs: NOW_MS,
      activeProblemList: [createProblem({ text: "x".repeat(500) })],
      eventList: [],
    });

    expect(text).toContain(`>${"x".repeat(299)}…`);
    expect(text).not.toContain("x".repeat(300));
    expectValidLayout(text, { hasFreeText: true });
  });

  it("writes a resolved event without a duration", () => {
    const text = buildProblemsText({
      nowMs: NOW_MS,
      activeProblemList: [],
      eventList: [createEvent({ kind: "resolved", durationMs: null })],
    });

    expect(text.split("\n").slice(-1)).toEqual(["12\\-01 15:17 ✅ Exchange silent — resolved"]);
    expectValidLayout(text);
  });

  it("writes the events from the newest to the oldest whatever order the source gives them in", () => {
    const text = buildProblemsText({
      nowMs: NOW_MS,
      activeProblemList: [],
      eventList: [
        createEvent({ atMs: Date.UTC(2026, 11, 1, 12, 5), title: "Data gap" }),
        createEvent({ atMs: Date.UTC(2026, 11, 1, 12, 12), kind: "resolved", title: "Data gap", durationMs: 60_000 }),
      ],
    });

    expect(text.split("\n").slice(4)).toEqual([
      "12\\-01 12:12 ✅ Data gap — resolved, lasted 1 min",
      "12\\-01 12:05 🔴 Data gap — raised",
    ]);
    expectValidLayout(text);
  });

  it("shows at most the 10 newest events, the newest first", () => {
    const eventList = Array.from({ length: 15 }, (_, index) =>
      createEvent({
        atMs: Date.UTC(2026, 11, 1, 10, index),
        key: `k${String(index)}`,
        title: `Problem ${String(index)}`,
      }),
    );
    const lineList = buildProblemsText({ nowMs: NOW_MS, activeProblemList: [], eventList }).split("\n");
    const eventLineList = lineList.slice(4);

    expect(eventLineList).toHaveLength(10);
    expect(eventLineList[0]).toBe("12\\-01 10:14 🔴 Problem 14 — raised");
    expect(eventLineList[9]).toBe("12\\-01 10:05 🔴 Problem 5 — raised");
  });

  it("keeps the newest events and drops the oldest when the text is too long", () => {
    const eventList = Array.from({ length: 10 }, (_, index) =>
      createEvent({
        atMs: Date.UTC(2026, 11, 1, 10, index),
        key: `k${String(index)}`,
        title: `E${String(index)}${"x".repeat(400)}`,
      }),
    );
    const text = buildProblemsText({ nowMs: NOW_MS, activeProblemList: [], eventList });

    expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
    expect(text).toContain("🔴 E9");
    expect(text).not.toContain("🔴 E0");
    expectValidLayout(text, { hasFreeText: true });
  });

  it("stays within the length limit and counts the problems that did not fit", () => {
    const activeProblemList = Array.from({ length: 12 }, (_, index) =>
      createProblem({ key: `k${String(index)}`, title: `Problem ${String(index)}`, text: "й".repeat(500) }),
    );
    const text = buildProblemsText({ nowMs: NOW_MS, activeProblemList, eventList: [] });
    const shownCount = (text.match(/^\*\d+\\\. Problem/gm) ?? []).length;

    expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
    expect(text).toContain("PROBLEMS — 12 active");
    expect(shownCount).toBeLessThan(12);
    expect(text).toContain(`…and ${String(12 - shownCount)} more`);
    expectValidLayout(text, { hasFreeText: true });
  });
});
