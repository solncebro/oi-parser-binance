const MINUTE_MS = 60_000;
const UTC_TIMESTAMP_TEXT_END = 19;
const UNKNOWN_TIME_TEXT = "unknown time";

function getMinuteStart(timestamp: number): number {
  return Math.floor(timestamp / MINUTE_MS) * MINUTE_MS;
}

function formatUtcTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);

  if (Number.isNaN(date.getTime())) {
    return UNKNOWN_TIME_TEXT;
  }

  return `${date.toISOString().slice(0, UTC_TIMESTAMP_TEXT_END).replace("T", " ")} UTC`;
}

export { formatUtcTimestamp, getMinuteStart, MINUTE_MS };
