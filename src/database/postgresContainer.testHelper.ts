import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { PostgreSqlContainer } from "@testcontainers/postgresql";

import type { DbmateFailure, StartedPostgres } from "./postgresContainer.types.js";

const POSTGRES_IMAGE = "postgres:18.6-trixie";
const FORBIDDEN_LOCAL_PORT = "5432";
const PROJECT_DIR = join(import.meta.dirname, "..", "..");
const DBMATE_PATH = join(PROJECT_DIR, "node_modules", ".bin", "dbmate");
const MIGRATIONS_DIR = join(PROJECT_DIR, "database", "migrations");
const PASSWORD_IN_URL_PATTERN = /(:\/\/[^:/@\s]+:)[^@\s]*@/g;

const execFileAsync = promisify(execFile);

function maskPasswordInText(text: string): string {
  return text.replace(PASSWORD_IN_URL_PATTERN, "$1***@");
}

function assertDatabaseUrlPortIsDisposable(databaseUrl: string): void {
  if (new URL(databaseUrl).port === FORBIDDEN_LOCAL_PORT) {
    throw new Error("Refusing to use port 5432: test database must be a disposable container");
  }
}

async function runDbmate(databaseUrl: string, commandList: string[]): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(DBMATE_PATH, ["--url", databaseUrl, ...commandList]);

    return `${stdout}${stderr}`;
  } catch (error) {
    const failure = error as DbmateFailure;
    const text = `dbmate failed: ${failure.message}\n${failure.stdout ?? ""}\n${failure.stderr ?? ""}`;

    throw new Error(maskPasswordInText(text), { cause: error });
  }
}

async function startPostgresContainer(): Promise<StartedPostgres> {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();

  try {
    const databaseUrl = `${container.getConnectionUri()}?sslmode=disable`;

    assertDatabaseUrlPortIsDisposable(databaseUrl);
    await runDbmate(databaseUrl, ["--migrations-dir", MIGRATIONS_DIR, "--no-dump-schema", "up"]);

    return {
      databaseUrl,
      stop: async () => {
        await container.stop();
      },
    };
  } catch (error) {
    await container.stop();

    throw error;
  }
}

export {
  assertDatabaseUrlPortIsDisposable,
  maskPasswordInText,
  MIGRATIONS_DIR,
  POSTGRES_IMAGE,
  runDbmate,
  startPostgresContainer,
};
