import type { ReplyRateLimiter } from "./replyRateLimiter.types.js";

function createReplyRateLimiter(minIntervalMs: number): ReplyRateLimiter {
  const lastAnswerAtByKey = new Map<string, number>();

  function tryAcquire(key: string): boolean {
    const now = Date.now();
    const lastAnswerAt = lastAnswerAtByKey.get(key);

    if (lastAnswerAt !== undefined && now - lastAnswerAt < minIntervalMs) {
      return false;
    }

    lastAnswerAtByKey.set(key, now);

    return true;
  }

  return { tryAcquire };
}

export { createReplyRateLimiter };
