import { describe, expect, it } from "vitest";

import { MAX_ERROR_TEXT_LENGTH, toSafeErrorText } from "./safeErrorText.js";

describe("safe error text", () => {
  it("hides the connection string with the password", () => {
    const text = toSafeErrorText(
      new Error("connect failed postgres://user:secretPassword9@127.0.0.1:5432/oi?x=1 done"),
    );

    expect(text).toBe("connect failed postgres://*** done");
    expect(text).not.toContain("secretPassword9");
  });

  it("hides the postgresql scheme too, in any letter case", () => {
    expect(toSafeErrorText(new Error("bad POSTGRESQL://u:p@h/d"))).toBe("bad postgres://***");
  });

  it("hides the bot token inside a request address", () => {
    const text = toSafeErrorText(new Error("request to https://api.telegram.org/bot123456:ABC-def_1/getMe failed"));

    expect(text).toBe("request to https://api.telegram.org/bot***/getMe failed");
  });

  it("joins lines and cuts the text to the limit", () => {
    expect(toSafeErrorText(new Error("first\nsecond\r\n  third"))).toBe("first second third");
    expect(toSafeErrorText(new Error("x".repeat(500)))).toHaveLength(MAX_ERROR_TEXT_LENGTH);
  });

  it("accepts a value that is not an error", () => {
    expect(toSafeErrorText("plain failure")).toBe("plain failure");
  });
});
