interface LayoutExpectation {
  allowedLongMonoLineCount?: number;
  hasFreeText?: boolean;
}

interface MonoSplit {
  monoLineList: string[];
  outsideLineList: string[];
}

export type { LayoutExpectation, MonoSplit };
