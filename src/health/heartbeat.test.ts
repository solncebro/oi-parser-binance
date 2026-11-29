import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readHeartbeatAgeMs, writeHeartbeat } from "./heartbeat.js";

describe("heartbeat", () => {
  let directoryPath = "";
  let filePath = "";

  beforeEach(async () => {
    directoryPath = await mkdtemp(path.join(tmpdir(), "oi-heartbeat-"));
    filePath = path.join(directoryPath, "heartbeat");
  });

  afterEach(async () => {
    await rm(directoryPath, { recursive: true, force: true });
  });

  it("writes the current time and reads back its age", async () => {
    const before = Date.now();

    await writeHeartbeat(filePath);

    const after = Date.now();
    const ageMs = await readHeartbeatAgeMs(filePath, after + 5000);

    expect(ageMs).not.toBeNull();
    expect(ageMs).toBeGreaterThanOrEqual(5000);
    expect(ageMs).toBeLessThanOrEqual(5000 + (after - before));
  });

  it("leaves no temporary file next to the heartbeat file", async () => {
    await writeHeartbeat(filePath);

    expect(await readdir(directoryPath)).toEqual(["heartbeat"]);
  });

  it("lets many writes run at the same time without an error and leaves a readable heartbeat", async () => {
    await Promise.all(Array.from({ length: 20 }, () => writeHeartbeat(filePath)));

    expect(await readHeartbeatAgeMs(filePath, Date.now() + 1000)).not.toBeNull();
    expect(await readdir(directoryPath)).toEqual(["heartbeat"]);
  });

  it("removes the temporary file when the rename fails", async () => {
    await mkdir(filePath);
    await writeFile(path.join(filePath, "occupied"), "x");

    await expect(writeHeartbeat(filePath)).rejects.toThrow();

    expect(await readdir(directoryPath)).toEqual(["heartbeat"]);
  });

  it("never lets a reader see a missing or empty file while the heartbeat is rewritten again and again", async () => {
    await writeHeartbeat(filePath);

    const writerState = { isWriting: true };
    const writer = (async () => {
      for (let i = 0; i < 300; i += 1) {
        await writeHeartbeat(filePath);
      }

      writerState.isWriting = false;
    })();
    let readCount = 0;
    let nullCount = 0;

    while (writerState.isWriting) {
      const ageMs = await readHeartbeatAgeMs(filePath, Date.now());

      readCount += 1;

      if (ageMs === null) {
        nullCount += 1;
      }
    }

    await writer;

    expect(readCount).toBeGreaterThan(0);
    expect(nullCount).toBe(0);
  });

  it("computes the age from the number in the file", async () => {
    await writeFile(filePath, "1000");

    expect(await readHeartbeatAgeMs(filePath, 4500)).toBe(3500);
  });

  it("returns null when the file does not exist", async () => {
    expect(await readHeartbeatAgeMs(path.join(directoryPath, "missing"), 4500)).toBeNull();
  });

  it("returns null when the path is a directory", async () => {
    expect(await readHeartbeatAgeMs(directoryPath, 4500)).toBeNull();
  });

  it("returns null when the file holds garbage", async () => {
    await writeFile(filePath, "not a number");

    expect(await readHeartbeatAgeMs(filePath, 4500)).toBeNull();
  });

  it("returns null when the file is empty", async () => {
    await writeFile(filePath, "");

    expect(await readHeartbeatAgeMs(filePath, 4500)).toBeNull();
  });
});
