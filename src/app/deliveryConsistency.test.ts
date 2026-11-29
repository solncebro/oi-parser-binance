import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { PackageManifest } from "./deliveryConsistency.testHelper.types.js";
import { MIGRATIONS_DIR, POSTGRES_IMAGE } from "../database/postgresContainer.testHelper.js";

const PROJECT_DIR = join(import.meta.dirname, "..", "..");
const COMPOSE_MIGRATIONS_DIR_PATTERN = /"--migrations-dir",\s*"([^"]+)"/;
const PACKAGE_MIGRATIONS_DIR_PATTERN = /--migrations-dir\s+(\S+)/;
const DOCKERFILE_NODE_VERSION_PATTERN = /^FROM node:(\d+)\./gm;
const DOCKERFILE_MIGRATIONS_COPY_PATTERN = /^COPY\b.*\bdatabase\/migrations\b/m;
const DOCKERFILE_HEALTHCHECK_PATTERN = /^HEALTHCHECK\b.*\bCMD \["node", "dist\/healthcheck\.js"\]/m;
const DOCKERFILE_COMMAND_PATTERN = /^CMD \["node", "dist\/main\.js"\]/m;
const COMPOSE_POSTGRES_IMAGE_PATTERN = /^\s+image:\s*(postgres:\S+)\s*$/m;

function readProjectFile(relativePath: string): string {
  return readFileSync(join(PROJECT_DIR, relativePath), "utf8");
}

function matchFirstGroup(text: string, pattern: RegExp): string {
  const matchedValue = pattern.exec(text)?.[1];

  if (matchedValue === undefined) {
    throw new Error(`Pattern ${String(pattern)} was not found`);
  }

  return matchedValue;
}

function listNodeMajorVersion(dockerfileText: string): string[] {
  return [...dockerfileText.matchAll(DOCKERFILE_NODE_VERSION_PATTERN)].flatMap((match) => match[1] ?? []);
}

function readFinalStage(dockerfileText: string): string {
  return dockerfileText.split(/^FROM /m).pop() ?? "";
}

describe("dockerfile readers", () => {
  const SAMPLE_DOCKERFILE_TEXT = [
    "FROM node:24.22.3-trixie-slim AS base",
    "FROM base AS dependencies",
    "FROM node:22.1.0-slim AS runtime",
    "COPY --chown=node:node database/migrations database/migrations",
  ].join("\n");

  it("lists the major version of every FROM node line, not only the first", () => {
    expect(listNodeMajorVersion(SAMPLE_DOCKERFILE_TEXT)).toEqual(["24", "22"]);
  });

  it("recognises the line that copies the migrations directory in the final stage only", () => {
    expect(readFinalStage(SAMPLE_DOCKERFILE_TEXT)).toMatch(DOCKERFILE_MIGRATIONS_COPY_PATTERN);
    expect(readFinalStage("FROM a\nCOPY database/migrations x\nFROM b\nCOPY package.json ./")).not.toMatch(
      DOCKERFILE_MIGRATIONS_COPY_PATTERN,
    );
  });
});

describe("delivery files consistency", () => {
  it("uses in compose.yaml the same database image as the test helper", () => {
    const composeImage = matchFirstGroup(readProjectFile("compose.yaml"), COMPOSE_POSTGRES_IMAGE_PATTERN);

    expect(composeImage).toBe(POSTGRES_IMAGE);
  });

  it("runs dist/healthcheck.js as the health check and dist/main.js as the command in the Dockerfile", () => {
    const dockerfileText = readProjectFile("Dockerfile");

    expect(dockerfileText).toMatch(DOCKERFILE_HEALTHCHECK_PATTERN);
    expect(dockerfileText).toMatch(DOCKERFILE_COMMAND_PATTERN);
  });

  it("uses in every FROM node line of the Dockerfile the same major Node version as .nvmrc", () => {
    const dockerfileMajorVersionList = listNodeMajorVersion(readProjectFile("Dockerfile"));
    const nvmrcMajorVersion = readProjectFile(".nvmrc").trim().replace(/^v/, "").split(".")[0];

    expect(dockerfileMajorVersionList.length).toBeGreaterThan(0);
    expect(dockerfileMajorVersionList.every((majorVersion) => majorVersion === nvmrcMajorVersion)).toBe(true);
  });

  it("puts the migrations directory into the final image of the Dockerfile", () => {
    expect(readFinalStage(readProjectFile("Dockerfile"))).toMatch(DOCKERFILE_MIGRATIONS_COPY_PATTERN);
  });

  it("uses one existing migrations directory with an sql file in compose.yaml, package.json and the test helper", () => {
    const composeMigrationsDir = matchFirstGroup(readProjectFile("compose.yaml"), COMPOSE_MIGRATIONS_DIR_PATTERN);
    const packageScriptText = (JSON.parse(readProjectFile("package.json")) as PackageManifest).scripts.migrate;

    expect(packageScriptText).toBeDefined();

    const packageMigrationsDir = matchFirstGroup(packageScriptText ?? "", PACKAGE_MIGRATIONS_DIR_PATTERN);

    expect(composeMigrationsDir).toBe(packageMigrationsDir);
    expect(join(PROJECT_DIR, composeMigrationsDir)).toBe(MIGRATIONS_DIR);

    const fileNameList = readdirSync(join(PROJECT_DIR, composeMigrationsDir));

    expect(fileNameList.some((fileName) => fileName.endsWith(".sql"))).toBe(true);
  });
});
