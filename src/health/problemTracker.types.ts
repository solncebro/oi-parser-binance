import type { Alert, AlertSender } from "../shared/oiParser.types.js";
import type { ActiveProblem, ProblemEvent } from "./healthMonitor.types.js";

interface ProblemSpec {
  key: string;
  title: string;
  confirmMs: number;
}

interface Problem extends ProblemSpec {
  text: string;
  alert: Alert;
}

interface CreateProblemTrackerArgs {
  alertSender: AlertSender;
}

interface ProblemTracker {
  raise(problem: Problem): void;
  clear(key: string): void;
  getActiveProblemList(): ActiveProblem[];
  getRecentEventList(limit: number): ProblemEvent[];
}

interface ProblemState {
  title: string;
  text: string;
  sinceMs: number;
  confirmMs: number;
  normalSinceMs: number | null;
  alertKeySet: Set<string>;
  isAnnounced: boolean;
}

interface ParkedResolved {
  title: string;
  sinceMs: number;
  resolvedAtMs: number;
}

export type { CreateProblemTrackerArgs, ParkedResolved, Problem, ProblemSpec, ProblemState, ProblemTracker };
