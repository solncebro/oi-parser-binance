import { AlertDecisionEnum } from "../shared/oiParser.types.js";
import { formatDuration } from "./durationText.js";
import type { ActiveProblem, ProblemEvent } from "./healthMonitor.types.js";
import type { CreateProblemTrackerArgs, Problem, ProblemState, ProblemTracker } from "./problemTracker.types.js";

const MAX_EVENT_COUNT = 50;
const RESET_AFTER_EPISODE_MS = 1_800_000;

function createProblemTracker(args: CreateProblemTrackerArgs): ProblemTracker {
  const { alertSender } = args;
  const stateByKey = new Map<string, ProblemState>();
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

  function raise(problem: Problem): void {
    const existingState = stateByKey.get(problem.key);
    const state = existingState ?? openProblem(problem, Date.now());

    if (existingState !== undefined) {
      state.title = problem.title;
      state.text = problem.text;
      state.confirmMs = problem.confirmMs;
      state.normalSinceMs = null;
      state.alertKeySet.add(problem.alert.key);
    }

    if (alertSender.sendAlert(problem.alert) === AlertDecisionEnum.Sent) {
      state.isAnnounced = true;
    }
  }

  function closeProblem(key: string, state: ProblemState, now: number): void {
    const durationMs = now - state.sinceMs;

    stateByKey.delete(key);
    recordEvent({ atMs: now, kind: "resolved", key, title: state.title, durationMs });

    if (state.isAnnounced) {
      alertSender.sendAlert({
        key: `resolved:${key}`,
        text: `Resolved: ${state.title} (lasted ${formatDuration(durationMs)})`,
        minRepeatIntervalMs: 0,
        isRoutine: true,
      });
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
