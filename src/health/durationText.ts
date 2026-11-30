import { MINUTE_MS } from "../shared/time.js";

const SECOND_MS = 1000;
const HOUR_MS = 60 * MINUTE_MS;

function formatDuration(durationMs: number): string {
  if (durationMs < MINUTE_MS) {
    return `${String(Math.floor(durationMs / SECOND_MS))} s`;
  }

  if (durationMs < HOUR_MS) {
    return `${String(Math.floor(durationMs / MINUTE_MS))} min`;
  }

  const hourCount = Math.floor(durationMs / HOUR_MS);
  const minuteCount = Math.floor((durationMs % HOUR_MS) / MINUTE_MS);

  if (minuteCount === 0) {
    return `${String(hourCount)} h`;
  }

  return `${String(hourCount)} h ${String(minuteCount)} min`;
}

export { formatDuration };
