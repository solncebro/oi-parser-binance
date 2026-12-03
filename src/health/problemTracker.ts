import type { Alert } from "../shared/oiParser.types.js";
import { formatUtcTimestamp } from "../shared/time.js";
import { formatDuration } from "./durationText.js";
import type { ActiveProblem, ProblemEvent } from "./healthMonitor.types.js";
import type {
  CreateProblemTrackerArgs,
  ParkedResolved,
  Problem,
  ProblemState,
  ProblemTracker,
} from "./problemTracker.types.js";

const MAX_EVENT_COUNT = 50;
const RESET_AFTER_EPISODE_MS = 1_800_000;

function buildOngoingAlert(alert: Alert, sinceMs: number): Alert {
  return { ...alert, text: `${alert.text} (ongoing since ${formatUtcTimestamp(sinceMs)})` };
}

function createProblemTracker(args: CreateProblemTrackerArgs): ProblemTracker {
  const { alertSender } = args;
  const stateByKey = new Map<string, ProblemState>();
  const parkedResolvedByKey = new Map<string, ParkedResolved>();
  const eventList: ProblemEvent[] = [];

  function recordEvent(event: ProblemEvent): void {
    eventList.unshift(event);
    eventList.splice(MAX_EVENT_COUNT);
  }

  function openProblem(problem: Problem, now: number): ProblemState {
    const state: ProblemState = {
      title: problem.title,
      text: problem.text,
      sinceMs: now,
      confirmMs: problem.confirmMs,
      normalSinceMs: null,
      alertKeySet: new Set([problem.alert.key]),
      isAnnounced: false,
    };

    stateByKey.set(problem.key, state);
    recordEvent({ atMs: now, kind: "raised", key: problem.key, title: problem.title, durationMs: null });

    return state;
  }

  function sendResolved(key: string, parkedResolved: ParkedResolved): void {
    const { title, sinceMs, resolvedAtMs } = parkedResolved;

    alertSender.sendAlert({
      key: `resolved:${key}`,
      text: `Resolved: ${title} (since ${formatUtcTimestamp(sinceMs)}, lasted ${formatDuration(resolvedAtMs - sinceMs)})`,
      minRepeatIntervalMs: 0,
      isRoutine: true,
      occurredAtMs: resolvedAtMs,
    });
  }

  function handleDelivered(key: string): void {
    const state = stateByKey.get(key);

    if (state !== undefined) {
      state.isAnnounced = true;

      return;
    }

    const parkedResolved = parkedResolvedByKey.get(key);

    if (parkedResolved === undefined) {
      return;
    }

    parkedResolvedByKey.delete(key);
    sendResolved(key, parkedResolved);
  }

  function raise(problem: Problem): void {
    parkedResolvedByKey.delete(problem.key);

    const existingState = stateByKey.get(problem.key);
    const state = existingState ?? openProblem(problem, Date.now());

    if (existingState !== undefined) {
      state.title = problem.title;
      state.text = problem.text;
      state.confirmMs = problem.confirmMs;
      state.normalSinceMs = null;
      state.alertKeySet.add(problem.alert.key);
    }

    const alert = existingState === undefined ? problem.alert : buildOngoingAlert(problem.alert, existingState.sinceMs);

    alertSender.sendAlert(alert, () => {
      handleDelivered(problem.key);
    });
  }

  function closeProblem(key: string, state: ProblemState, now: number): void {
    const durationMs = now - state.sinceMs;

    stateByKey.delete(key);
    recordEvent({ atMs: now, kind: "resolved", key, title: state.title, durationMs });

    const parkedResolved: ParkedResolved = { title: state.title, sinceMs: state.sinceMs, resolvedAtMs: now };

    if (state.isAnnounced) {
      sendResolved(key, parkedResolved);
    } else {
      parkedResolvedByKey.set(key, parkedResolved);
    }

    if (durationMs < RESET_AFTER_EPISODE_MS) {
      return;
    }

    for (const alertKey of state.alertKeySet) {
      alertSender.resetKey(alertKey);
    }
  }

  function clear(key: string): void {
    const state = stateByKey.get(key);

    if (state === undefined) {
      return;
    }

    const now = Date.now();

    state.normalSinceMs ??= now;

    if (now - state.normalSinceMs < state.confirmMs) {
      return;
    }

    closeProblem(key, state, now);
  }

  function getActiveProblemList(): ActiveProblem[] {
    return [...stateByKey.entries()].map(([key, state]) => ({
      key,
      title: state.title,
      text: state.text,
      sinceMs: state.sinceMs,
    }));
  }

  function getRecentEventList(limit: number): ProblemEvent[] {
    return eventList.slice(0, Math.max(0, limit));
  }

  return { raise, clear, getActiveProblemList, getRecentEventList };
}

export { createProblemTracker };
