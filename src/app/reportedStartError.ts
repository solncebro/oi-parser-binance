class ReportedStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportedStartError";
  }
}

export { ReportedStartError };
