import { MINUTE_MS } from "../shared/time.js";

const SECOND_MS = 1000;
const HOUR_MS = 3_600_000;
const CLOCK_TEXT_START = 11;
const CLOCK_TEXT_END = 16;
const DATE_TIME_TEXT_END = 16;

function formatDuration(durationMs: number): string {
  const safeMs = Math.max(0, durationMs);

  if (safeMs >= HOUR_MS) {
    const hourCount = Math.floor(safeMs / HOUR_MS);
    const minuteCount = Math.floor((safeMs % HOUR_MS) / MINUTE_MS);

    return minuteCount === 0 ? `${String(hourCount)} h` : `${String(hourCount)} h ${String(minuteCount)} min`;
  }

  if (safeMs >= MINUTE_MS) {
    const minuteCount = Math.floor(safeMs / MINUTE_MS);
    const secondCount = Math.floor((safeMs % MINUTE_MS) / SECOND_MS);

    return secondCount === 0 ? `${String(minuteCount)} min` : `${String(minuteCount)} min ${String(secondCount)} s`;
  }

  return `${String(Math.floor(safeMs / SECOND_MS))} s`;
}

function formatUtcDateTime(timestampMs: number): string {
  return `${new Date(timestampMs).toISOString().slice(0, DATE_TIME_TEXT_END).replace("T", " ")} UTC`;
}

function formatUtcClock(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(CLOCK_TEXT_START, CLOCK_TEXT_END);
}

function pluralize(count: number, singular: string): string {
  return `${String(count)} ${count === 1 ? singular : `${singular}s`}`;
}

export { formatDuration, formatUtcClock, formatUtcDateTime, pluralize };
