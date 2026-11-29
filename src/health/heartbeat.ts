import { readFile, rename, rm, writeFile } from "node:fs/promises";

const HEARTBEAT_PATTERN = /^\d+$/;
let writeCounter = 0;

async function writeHeartbeat(filePath: string): Promise<void> {
  writeCounter += 1;

  const temporaryFilePath = `${filePath}.${String(process.pid)}.${String(writeCounter)}.tmp`;

  try {
    await writeFile(temporaryFilePath, String(Date.now()));
    await rename(temporaryFilePath, filePath);
  } catch (error) {
    await rm(temporaryFilePath, { force: true }).catch(() => undefined);

    throw error;
  }
}

async function readHeartbeatAgeMs(filePath: string, now: number): Promise<number | null> {
  let content: string;

  try {
    content = (await readFile(filePath, "utf8")).trim();
  } catch {
    return null;
  }

  if (!HEARTBEAT_PATTERN.test(content)) {
    return null;
  }

  return now - Number(content);
}

export { readHeartbeatAgeMs, writeHeartbeat };
