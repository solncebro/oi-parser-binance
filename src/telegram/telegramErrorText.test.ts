import { describe, expect, it } from "vitest";

import { describeError, maskBotToken } from "./telegramErrorText.js";

describe("telegram error text", () => {
  it("hides the bot key in a request address", () => {
    expect(maskBotToken("request to https://api.telegram.org/bot123456:ABC-def_1/sendMessage failed")).toBe(
      "request to https://api.telegram.org/bot***/sendMessage failed",
    );
  });

  it("hides every bot key in a text", () => {
    expect(maskBotToken("bot1:aa and bot2:bb")).toBe("bot*** and bot***");
  });

  it("takes the message of an error and the text of anything else, both without the bot key", () => {
    expect(describeError(new Error("failed bot123456:ABC-def_1"))).toBe("failed bot***");
    expect(describeError("plain bot123456:ABC-def_1")).toBe("plain bot***");
  });
});
