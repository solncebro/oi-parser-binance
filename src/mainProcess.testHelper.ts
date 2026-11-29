import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MainProcessResult, RunMainUntilSignalArgs } from "./mainProcess.testHelper.types.js";

const PROJECT_DIR = join(import.meta.dirname, "..");
const DATABASE_NOT_READY_MARKER = '"msg":"Database is not ready, waiting"';
const UNREACHABLE_DATABASE_URL = "postgres://oi_test:oi_test@127.0.0.1:1/oi_test";
const DEFAULT_WAIT_TIMEOUT_MS = 20_000;
const spawnedChildList: ChildProcess[] = [];

function isChildAlive(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

function countAliveMainProcesses(): number {
  return spawnedChildList.filter(isChildAlive).length;
}

async function runMainUntilSignal(args: RunMainUntilSignalArgs): Promise<MainProcessResult> {
  const heartbeatFilePath = join(tmpdir(), `oi-parser-main-heartbeat-${randomUUID()}`);
  const preloadArgumentList = args.preloadCodeList.flatMap((code) => [
    "--import",
    `data:text/javascript,${encodeURIComponent(code)}`,
  ]);
  const child = spawn(process.execPath, [...preloadArgumentList, "--import", "tsx", "src/main.ts"], {
    cwd: PROJECT_DIR,
    env: {
      PATH: process.env.PATH,
      DATABASE_URL: args.databaseUrl ?? UNREACHABLE_DATABASE_URL,
      SOURCE_ADDRESS_LIST: args.sourceAddressList ?? "127.0.0.1",
      LOG_LEVEL: "info",
      HEARTBEAT_FILE_PATH: heartbeatFilePath,
    },
  });
  spawnedChildList.push(child);

  let stdout = "";
  let stderr = "";
  let isSignalSent = false;

  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();

    if ((args.isSignalWanted ?? true) && !isSignalSent && stdout.includes(DATABASE_NOT_READY_MARKER)) {
      isSignalSent = true;
      child.kill("SIGTERM");
    }
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  const closePromise = new Promise<number | null>((resolve) => {
    child.on("close", (code) => {
      resolve(code);
    });
  });
  const waitTimeoutMs = args.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutHandle = setTimeout(() => {
      reject(new Error(`Main process did not exit within ${String(waitTimeoutMs)} ms`));
    }, waitTimeoutMs);
  });

  try {
    const exitCode = await Promise.race([closePromise, timeoutPromise]);

    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timeoutHandle);

    if (isChildAlive(child)) {
      child.kill("SIGKILL");
      await closePromise;
    }

    await rm(heartbeatFilePath, { force: true });
  }
}

export { countAliveMainProcesses, runMainUntilSignal };
