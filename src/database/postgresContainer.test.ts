import { describe, expect, it } from "vitest";
import {
  assertDatabaseUrlPortIsDisposable,
  MIGRATIONS_DIR,
  maskPasswordInText,
  runDbmate,
} from "./postgresContainer.testHelper.js";

describe("assertDatabaseUrlPortIsDisposable", () => {
  it("refuses the default port 5432", () => {
    expect(() => {
      assertDatabaseUrlPortIsDisposable("postgres://user:secret@localhost:5432/test?sslmode=disable");
    }).toThrow("Refusing to use port 5432");
  });

  it("accepts any other port", () => {
    expect(() => {
      assertDatabaseUrlPortIsDisposable("postgres://user:secret@localhost:55006/test?sslmode=disable");
    }).not.toThrow();
  });
});

describe("maskPasswordInText", () => {
  it("replaces the password in every connection string", () => {
    const masked = maskPasswordInText("a postgres://user:secret@host:1/db b postgres://other:pass%40word@host:2/db");

    expect(masked).toBe("a postgres://user:***@host:1/db b postgres://other:***@host:2/db");
  });
});

describe("runDbmate", () => {
  it("does not leak the password into the error text", async () => {
    const failure = await runDbmate("postgres://user:topsecretvalue@127.0.0.1:1/test?sslmode=disable", [
      "--migrations-dir",
      MIGRATIONS_DIR,
      "status",
    ]).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("dbmate failed");
    expect((failure as Error).message).toContain("user:***@");
    expect((failure as Error).message).not.toContain("topsecretvalue");
  });
});
