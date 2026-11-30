import { MINUTE_MS } from "../shared/time.js";
import type { BuildSweepScheduleArgs, SweepSchedule, SweepScheduleEntry } from "./sweepSchedule.types.js";

class SweepScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SweepScheduleError";
  }
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new SweepScheduleError(`${name} must be a positive integer, got ${String(value)}`);
  }
}

function assertInput(args: BuildSweepScheduleArgs, lastOffsetMs: number): void {
  assertPositiveInteger("addressCount", args.addressCount);
  assertPositiveInteger("symbolCount", args.symbolCount);
  assertPositiveInteger("budgetPerAddress", args.budgetPerAddress);

  if (!Number.isFinite(args.endGuardMs) || args.endGuardMs < 0) {
    throw new SweepScheduleError(`endGuardMs must not be negative, got ${String(args.endGuardMs)}`);
  }

  if (!Number.isFinite(args.denseWindowStartMs) || args.denseWindowStartMs < 0) {
    throw new SweepScheduleError(`denseWindowStartMs must not be negative, got ${String(args.denseWindowStartMs)}`);
  }

  if (!(args.denseWindowStartMs < args.denseWindowEndMs && args.denseWindowEndMs < lastOffsetMs)) {
    throw new SweepScheduleError(
      `dense window must satisfy denseWindowStartMs < denseWindowEndMs < ${String(lastOffsetMs)} (minute minus endGuardMs), got ${String(args.denseWindowStartMs)}, ${String(args.denseWindowEndMs)}`,
    );
  }

  if (
    !Number.isFinite(args.denseSweepSharePercent) ||
    args.denseSweepSharePercent < 1 ||
    args.denseSweepSharePercent > 100
  ) {
    throw new SweepScheduleError(
      `denseSweepSharePercent must be between 1 and 100, got ${String(args.denseSweepSharePercent)}`,
    );
  }
}

function countDenseSweeps(sweepCount: number, sharePercent: number): number {
  const minimumCount = sweepCount >= 2 ? 2 : 1;

  return Math.min(sweepCount, Math.max(minimumCount, Math.round((sweepCount * sharePercent) / 100)));
}

function buildSweepSchedule(args: BuildSweepScheduleArgs): SweepSchedule {
  const lastOffsetMs = MINUTE_MS - args.endGuardMs;

  assertInput(args, lastOffsetMs);

  const sweepsPerAddress = Math.floor(args.budgetPerAddress / args.symbolCount);

  if (sweepsPerAddress < 1) {
    throw new SweepScheduleError(
      `${String(args.symbolCount)} symbols do not fit into the budget of ${String(args.budgetPerAddress)} requests per address per minute`,
    );
  }

  const sweepCount = args.addressCount * sweepsPerAddress;
  const denseCount = countDenseSweeps(sweepCount, args.denseSweepSharePercent);
  const sparseCount = sweepCount - denseCount;
  const denseSpanMs = args.denseWindowEndMs - args.denseWindowStartMs;
  const sparseSpanMs = lastOffsetMs - args.denseWindowEndMs;
  const sweepList: SweepScheduleEntry[] = [];

  for (let index = 0; index < sweepCount; index += 1) {
    const offsetMs =
      index < denseCount
        ? args.denseWindowStartMs + (denseCount === 1 ? 0 : (index * denseSpanMs) / (denseCount - 1))
        : args.denseWindowEndMs + ((index - denseCount + 1) * sparseSpanMs) / sparseCount;

    sweepList.push({ offsetMs: Math.round(offsetMs), addressIndex: index % args.addressCount });
  }

  return { sweepsPerAddress, sweepList };
}

export { buildSweepSchedule, SweepScheduleError };
