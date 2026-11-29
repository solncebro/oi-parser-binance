import { Writable } from "node:stream";

import { describe, expect, it } from "vitest";

import { createLogger } from "./logger.js";

function createMemoryStream(chunkList: string[]): Writable {
  return new Writable({
    write(chunk: Buffer, _encoding, callback): void {
      chunkList.push(chunk.toString());
      callback();
    },
  });
}

describe("createLogger redaction", () => {
  it("hides a nested bot token", () => {
    const chunkList: string[] = [];
    const logger = createLogger({ level: "info", appVersion: "test" }, createMemoryStream(chunkList));

    logger.info({ config: { telegram: { botToken: "VISIBLE-TOKEN" } } }, "probe");

    expect(chunkList.join("")).toContain("probe");
    expect(chunkList.join("")).not.toContain("VISIBLE-TOKEN");
  });

  it("hides a nested database url", () => {
    const chunkList: string[] = [];
    const logger = createLogger({ level: "info", appVersion: "test" }, createMemoryStream(chunkList));

    logger.info({ config: { storage: { databaseUrl: "VISIBLE-URL" } } }, "probe");

    expect(chunkList.join("")).not.toContain("VISIBLE-URL");
  });

  it("hides top-level and one-level values", () => {
    const chunkList: string[] = [];
    const logger = createLogger({ level: "info", appVersion: "test" }, createMemoryStream(chunkList));

    logger.info({ botToken: "VISIBLE-A", config: { databaseUrl: "VISIBLE-B" } }, "probe");

    expect(chunkList.join("")).not.toContain("VISIBLE-A");
    expect(chunkList.join("")).not.toContain("VISIBLE-B");
  });

  it("writes constant fields", () => {
    const chunkList: string[] = [];
    const logger = createLogger({ level: "info", appVersion: "1.2.3" }, createMemoryStream(chunkList));

    logger.info("probe");

    const record = JSON.parse(chunkList.join("")) as Record<string, unknown>;

    expect(record.service).toBe("oi-parser-binance");
    expect(record.version).toBe("1.2.3");
  });
});
