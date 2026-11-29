const MINUTE_MS = 60_000;

function getMinuteStart(timestamp: number): number {
  return Math.floor(timestamp / MINUTE_MS) * MINUTE_MS;
}

export { getMinuteStart, MINUTE_MS };
