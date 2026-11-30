interface ReplyRateLimiter {
  tryAcquire(key: string): boolean;
}

export type { ReplyRateLimiter };
