interface ActiveProblem {
  key: string;
  title: string;
  text: string;
  sinceMs: number;
}

interface ProblemEvent {
  atMs: number;
  kind: "raised" | "resolved";
  key: string;
  title: string;
  durationMs: number | null;
}

interface ProblemSource {
  getActiveProblemList(): ActiveProblem[];
  getRecentEventList(limit: number): ProblemEvent[];
}

enum BotReportEnum {
  Status = "status",
  Gaps = "gaps",
  Lag = "lag",
  Problems = "problems",
}

export { BotReportEnum };
export type { ActiveProblem, ProblemEvent, ProblemSource };
