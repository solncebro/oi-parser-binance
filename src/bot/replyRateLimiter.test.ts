import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createReplyRateLimiter } from "./replyRateLimiter.js";

describe("reply rate limiter", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows the first answer and refuses the next one within the interval", () => {
    const limiter = createReplyRateLimiter(2000);

    expect(limiter.tryAcquire("1:status")).toBe(true);

    vi.setSystemTime(1_001_999);

    expect(limiter.tryAcquire("1:status")).toBe(false);
  });

  it("allows an answer exactly when the interval has passed", () => {
    const limiter = createReplyRateLimiter(2000);

    limiter.tryAcquire("1:status");
    vi.setSystemTime(1_002_000);

    expect(limiter.tryAcquire("1:status")).toBe(true);
  });

  it("does not move the window when an answer is refused", () => {
    const limiter = createReplyRateLimiter(2000);

    limiter.tryAcquire("1:status");
    vi.setSystemTime(1_001_500);
    limiter.tryAcquire("1:status");
    vi.setSystemTime(1_002_000);

    expect(limiter.tryAcquire("1:status")).toBe(true);
  });

  it("counts each chat and each command separately", () => {
    const limiter = createReplyRateLimiter(2000);

    limiter.tryAcquire("1:status");

    expect(limiter.tryAcquire("2:status")).toBe(true);
    expect(limiter.tryAcquire("1:gaps")).toBe(true);
    expect(limiter.tryAcquire("1:status")).toBe(false);
  });
});
