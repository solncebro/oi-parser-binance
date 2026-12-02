import { describe, expect, it } from "vitest";

import {
  createMarkdownRejectedError,
  createMessageNotModifiedError,
  createTelegramError,
} from "./fakeTelegram.testHelper.js";
import { isMessageNotModifiedError } from "./messageNotModified.js";

describe("isMessageNotModifiedError", () => {
  it("recognises the refusal that the message is not modified", () => {
    expect(isMessageNotModifiedError(createMessageNotModifiedError())).toBe(true);
  });

  it("does not take a refusal with code 400 and another description", () => {
    expect(isMessageNotModifiedError(createMarkdownRejectedError())).toBe(false);
  });

  it("does not take the same description under another code", () => {
    const error = Object.assign(new Error("x"), {
      response: { ok: false, error_code: 429, description: "Bad Request: message is not modified" },
    });

    expect(isMessageNotModifiedError(error)).toBe(false);
  });

  it("does not take an error without the answer of Telegram", () => {
    expect(isMessageNotModifiedError(new Error("message is not modified"))).toBe(false);
    expect(isMessageNotModifiedError(createTelegramError(400, "message is not modified"))).toBe(false);
  });

  it("does not take a description that is not text", () => {
    expect(isMessageNotModifiedError({ response: { error_code: 400, description: 5 } })).toBe(false);
  });

  it("does not take values that are not errors", () => {
    expect(isMessageNotModifiedError(undefined)).toBe(false);
    expect(isMessageNotModifiedError(null)).toBe(false);
    expect(isMessageNotModifiedError("message is not modified")).toBe(false);
  });
});
