function computePercentile(valueList: number[], percent: number): number | null {
  if (valueList.length === 0) {
    return null;
  }

  const sortedList = [...valueList].sort((left, right) => left - right);
  const rank = Math.max(1, Math.ceil((percent * sortedList.length) / 100));

  return sortedList[Math.min(rank, sortedList.length) - 1] ?? null;
}

export { computePercentile };
