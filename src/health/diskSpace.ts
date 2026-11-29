import { statfs } from "node:fs/promises";

async function readDiskFreePercent(directoryPath: string): Promise<number> {
  const stats = await statfs(directoryPath);

  if (stats.blocks === 0) {
    return 100;
  }

  return (stats.bavail / stats.blocks) * 100;
}

export { readDiskFreePercent };
