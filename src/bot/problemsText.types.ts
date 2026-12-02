import type { ActiveProblem, ProblemEvent } from "./bot.types.js";

interface BuildProblemsTextArgs {
  nowMs: number;
  activeProblemList: ActiveProblem[];
  eventList: ProblemEvent[];
}

interface BuildProblemsBodyArgs {
  nowMs: number;
  activeProblemList: ActiveProblem[];
  eventList: ProblemEvent[];
  shownCount: number;
}

interface BuildProblemSectionListArgs {
  nowMs: number;
  activeProblemList: ActiveProblem[];
  shownCount: number;
}

interface BuildEventSectionArgs {
  eventList: ProblemEvent[];
  shownCount: number;
}

export type { BuildEventSectionArgs, BuildProblemSectionListArgs, BuildProblemsBodyArgs, BuildProblemsTextArgs };
