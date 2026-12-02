import { MINUTE_MS } from "../shared/time.js";

const SECOND_MS = 1000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const DATE_TIME_TEXT_END = 16;
const DAY_CLOCK_TEXT_START = 5;

function formatDuration(durationMs: number): string {
  const safeMs = Math.max(0, durationMs);

  if (safeMs >= DAY_MS) {
    const dayCount = Math.floor(safeMs / DAY_MS);
    const hourCount = Math.floor((safeMs % DAY_MS) / HOUR_MS);

    return hourCount === 0 ? `${String(dayCount)} d` : `${String(dayCount)} d ${String(hourCount)} h`;
  }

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

function formatUtcDayClock(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(DAY_CLOCK_TEXT_START, DATE_TIME_TEXT_END).replace("T", " ");
}

function pluralize(count: number, singular: string): string {
  return `${String(count)} ${count === 1 ? singular : `${singular}s`}`;
}

export { formatDuration, formatUtcDateTime, formatUtcDayClock, pluralize };
