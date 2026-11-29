import { readHeartbeatAgeMs } from "./health/heartbeat.js";
import { DEFAULT_HEARTBEAT_FILE_PATH } from "./shared/defaults.js";

const HEARTBEAT_MAX_AGE_MS = 30_000;

function resolveHeartbeatFilePath(): string {
  const configuredPath = process.env.HEARTBEAT_FILE_PATH?.trim() ?? "";

  if (configuredPath === "") {
    return DEFAULT_HEARTBEAT_FILE_PATH;
  }

  return configuredPath;
}

async function main(): Promise<void> {
  const filePath = resolveHeartbeatFilePath();
  const ageMs = await readHeartbeatAgeMs(filePath, Date.now());

  if (ageMs === null) {
    process.stderr.write(`Heartbeat file ${filePath} is missing or unreadable\n`);
    process.exitCode = 1;

    return;
  }

  if (ageMs > HEARTBEAT_MAX_AGE_MS) {
    process.stderr.write(
      `Heartbeat file ${filePath} is ${String(ageMs)} ms old (limit ${String(HEARTBEAT_MAX_AGE_MS)} ms)\n`,
    );
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
