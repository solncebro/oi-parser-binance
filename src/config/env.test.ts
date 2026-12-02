import { describe, expect, it } from "vitest";

import { DEFAULT_HEARTBEAT_FILE_PATH } from "../shared/defaults.js";
import { loadConfig } from "./env.js";

const DATABASE_URL_VALUE = "postgres://secretUser:secretPassword9@127.0.0.1:5432/oi";
const BOT_TOKEN_VALUE = "123456:secretBotTokenValue";

function createEnvironment(overrideList: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    DATABASE_URL: DATABASE_URL_VALUE,
    SOURCE_ADDRESS_LIST: "127.0.0.1",
    ...overrideList,
  };
}

function getErrorMessage(environment: NodeJS.ProcessEnv): string {
  try {
    loadConfig(environment);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }

  return "";
}

describe("loadConfig defaults", () => {
  it("accepts the smallest valid environment and applies defaults", () => {
    expect(loadConfig(createEnvironment())).toEqual({
      databaseUrl: DATABASE_URL_VALUE,
      sourceAddressList: ["127.0.0.1"],
      weightBudgetPerAddress: 2200,
      weightPauseThreshold: 2250,
      requestTimeoutMs: 4000,
      symbolRefreshIntervalMs: 300000,
      observationGapLimitMs: 30000,
      pollMode: "sweep",
      denseWindowStartMs: 1600,
      denseWindowEndMs: 10000,
      denseSweepSharePercent: 50,
      sweepEndGuardMs: 2000,
      flushIntervalMs: 1000,
      telegram: null,
      logLevel: "info",
      appVersion: "dev",
      heartbeatFilePath: DEFAULT_HEARTBEAT_FILE_PATH,
    });
  });

  it("treats whitespace-only values as missing", () => {
    const config = loadConfig(
      createEnvironment({ LOG_LEVEL: "   ", APP_VERSION: " ", TELEGRAM_BOT_TOKEN: " ", TELEGRAM_CHAT_ID_LIST: "  " }),
    );

    expect(config.logLevel).toBe("info");
    expect(config.appVersion).toBe("dev");
    expect(config.telegram).toBeNull();
  });

  it("reads every explicit value", () => {
    const config = loadConfig(
      createEnvironment({
        SOURCE_ADDRESS_LIST: "10.0.0.1, 10.0.0.2",
        WEIGHT_BUDGET_PER_ADDRESS: "1000",
        WEIGHT_PAUSE_THRESHOLD: "1500",
        REQUEST_TIMEOUT_MS: "5000",
        SYMBOL_REFRESH_INTERVAL_MS: "60000",
        OBSERVATION_GAP_LIMIT_MS: "20000",
        POLL_MODE: "round",
        DENSE_WINDOW_START_MS: "3000",
        DENSE_WINDOW_END_MS: "9000",
        DENSE_SWEEP_SHARE_PERCENT: "70",
        SWEEP_END_GUARD_MS: "1500",
        FLUSH_INTERVAL_MS: "500",
        TELEGRAM_BOT_TOKEN: BOT_TOKEN_VALUE,
        TELEGRAM_CHAT_ID_LIST: "-100200, 300",
        LOG_LEVEL: "debug",
        APP_VERSION: "1.2.3",
        HEARTBEAT_FILE_PATH: "/var/run/heartbeat",
      }),
    );

    expect(config).toEqual({
      databaseUrl: DATABASE_URL_VALUE,
      sourceAddressList: ["10.0.0.1", "10.0.0.2"],
      weightBudgetPerAddress: 1000,
      weightPauseThreshold: 1500,
      requestTimeoutMs: 5000,
      symbolRefreshIntervalMs: 60000,
      observationGapLimitMs: 20000,
      pollMode: "round",
      denseWindowStartMs: 3000,
      denseWindowEndMs: 9000,
      denseSweepSharePercent: 70,
      sweepEndGuardMs: 1500,
      flushIntervalMs: 500,
      telegram: { botToken: BOT_TOKEN_VALUE, chatIdList: ["-100200", "300"] },
      logLevel: "debug",
      appVersion: "1.2.3",
      heartbeatFilePath: "/var/run/heartbeat",
    });
  });
});

describe("loadConfig DATABASE_URL", () => {
  it("accepts postgresql scheme", () => {
    expect(loadConfig(createEnvironment({ DATABASE_URL: "postgresql://user:pw@host/db" })).databaseUrl).toBe(
      "postgresql://user:pw@host/db",
    );
  });

  it("rejects a missing value", () => {
    expect(getErrorMessage({ SOURCE_ADDRESS_LIST: "127.0.0.1" })).toContain("DATABASE_URL");
  });

  it("rejects a foreign scheme", () => {
    expect(getErrorMessage(createEnvironment({ DATABASE_URL: "mysql://user:pw@host/db" }))).toContain("DATABASE_URL");
  });

  it("rejects text that is not an address", () => {
    expect(getErrorMessage(createEnvironment({ DATABASE_URL: "not an address" }))).toContain("DATABASE_URL");
  });
});

describe("loadConfig SOURCE_ADDRESS_LIST", () => {
  it("trims spaces around parts", () => {
    expect(loadConfig(createEnvironment({ SOURCE_ADDRESS_LIST: " 1.2.3.4 ,  5.6.7.8 " })).sourceAddressList).toEqual([
      "1.2.3.4",
      "5.6.7.8",
    ]);
  });

  it("rejects a missing value", () => {
    expect(getErrorMessage({ DATABASE_URL: DATABASE_URL_VALUE })).toContain("SOURCE_ADDRESS_LIST");
  });

  it("rejects an empty part", () => {
    expect(getErrorMessage(createEnvironment({ SOURCE_ADDRESS_LIST: "1.2.3.4,,5.6.7.8" }))).toContain(
      "SOURCE_ADDRESS_LIST",
    );
  });

  it("rejects a trailing comma", () => {
    expect(getErrorMessage(createEnvironment({ SOURCE_ADDRESS_LIST: "1.2.3.4," }))).toContain("SOURCE_ADDRESS_LIST");
  });

  it("rejects a repeated address", () => {
    expect(getErrorMessage(createEnvironment({ SOURCE_ADDRESS_LIST: "1.2.3.4, 1.2.3.4" }))).toContain(
      "SOURCE_ADDRESS_LIST",
    );
  });

  it("rejects IPv6", () => {
    expect(getErrorMessage(createEnvironment({ SOURCE_ADDRESS_LIST: "::1" }))).toContain("SOURCE_ADDRESS_LIST");
  });

  it("rejects garbage", () => {
    expect(getErrorMessage(createEnvironment({ SOURCE_ADDRESS_LIST: "hello" }))).toContain("SOURCE_ADDRESS_LIST");
  });

  it("rejects an address with an out-of-range octet", () => {
    expect(getErrorMessage(createEnvironment({ SOURCE_ADDRESS_LIST: "256.1.1.1" }))).toContain("SOURCE_ADDRESS_LIST");
  });
});

describe("loadConfig WEIGHT_BUDGET_PER_ADDRESS", () => {
  it("accepts the lower bound", () => {
    expect(loadConfig(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "1" })).weightBudgetPerAddress).toBe(1);
  });

  it("accepts 2200", () => {
    expect(loadConfig(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "2200" })).weightBudgetPerAddress).toBe(2200);
  });

  it("rejects 2201", () => {
    expect(getErrorMessage(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "2201" }))).toContain(
      "WEIGHT_BUDGET_PER_ADDRESS",
    );
  });

  it("rejects zero", () => {
    expect(getErrorMessage(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "0" }))).toContain(
      "WEIGHT_BUDGET_PER_ADDRESS",
    );
  });

  it("rejects 2400", () => {
    expect(getErrorMessage(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "2400" }))).toContain(
      "WEIGHT_BUDGET_PER_ADDRESS",
    );
  });

  it("rejects a non-integer", () => {
    expect(getErrorMessage(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "21.5" }))).toContain(
      "WEIGHT_BUDGET_PER_ADDRESS",
    );
  });

  it("rejects text", () => {
    expect(getErrorMessage(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "abc" }))).toContain(
      "WEIGHT_BUDGET_PER_ADDRESS",
    );
  });
});

describe("loadConfig WEIGHT_PAUSE_THRESHOLD", () => {
  it("accepts 2250", () => {
    expect(loadConfig(createEnvironment({ WEIGHT_PAUSE_THRESHOLD: "2250" })).weightPauseThreshold).toBe(2250);
  });

  it("rejects 2251", () => {
    expect(getErrorMessage(createEnvironment({ WEIGHT_PAUSE_THRESHOLD: "2251" }))).toContain("WEIGHT_PAUSE_THRESHOLD");
  });

  it("rejects 2270, which left three requests of margin below the exchange limit", () => {
    expect(getErrorMessage(createEnvironment({ WEIGHT_PAUSE_THRESHOLD: "2270" }))).toContain("WEIGHT_PAUSE_THRESHOLD");
  });

  it("rejects a value above 2400", () => {
    expect(getErrorMessage(createEnvironment({ WEIGHT_PAUSE_THRESHOLD: "2401" }))).toContain("WEIGHT_PAUSE_THRESHOLD");
  });

  it("rejects a value equal to the budget", () => {
    expect(
      getErrorMessage(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "2100", WEIGHT_PAUSE_THRESHOLD: "2100" })),
    ).toContain("WEIGHT_PAUSE_THRESHOLD");
  });

  it("rejects a value below the budget", () => {
    expect(
      getErrorMessage(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "2100", WEIGHT_PAUSE_THRESHOLD: "2000" })),
    ).toContain("WEIGHT_PAUSE_THRESHOLD");
  });

  it("rejects a value 49 above the budget", () => {
    expect(
      getErrorMessage(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "2100", WEIGHT_PAUSE_THRESHOLD: "2149" })),
    ).toContain("WEIGHT_PAUSE_THRESHOLD");
  });

  it("accepts a value 50 above the budget", () => {
    expect(
      loadConfig(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "2100", WEIGHT_PAUSE_THRESHOLD: "2150" }))
        .weightPauseThreshold,
    ).toBe(2150);
  });

  it("compares against a custom budget", () => {
    expect(
      getErrorMessage(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "2200", WEIGHT_PAUSE_THRESHOLD: "2249" })),
    ).toContain("WEIGHT_PAUSE_THRESHOLD");
    expect(
      loadConfig(createEnvironment({ WEIGHT_BUDGET_PER_ADDRESS: "2200", WEIGHT_PAUSE_THRESHOLD: "2250" }))
        .weightPauseThreshold,
    ).toBe(2250);
  });

  it("rejects a non-integer", () => {
    expect(getErrorMessage(createEnvironment({ WEIGHT_PAUSE_THRESHOLD: "2250.5" }))).toContain(
      "WEIGHT_PAUSE_THRESHOLD",
    );
  });
});

describe("loadConfig REQUEST_TIMEOUT_MS", () => {
  it("accepts both bounds", () => {
    expect(loadConfig(createEnvironment({ REQUEST_TIMEOUT_MS: "1000" })).requestTimeoutMs).toBe(1000);
    expect(loadConfig(createEnvironment({ REQUEST_TIMEOUT_MS: "60000" })).requestTimeoutMs).toBe(60000);
  });

  it("rejects values outside the range", () => {
    expect(getErrorMessage(createEnvironment({ REQUEST_TIMEOUT_MS: "999" }))).toContain("REQUEST_TIMEOUT_MS");
    expect(getErrorMessage(createEnvironment({ REQUEST_TIMEOUT_MS: "60001" }))).toContain("REQUEST_TIMEOUT_MS");
  });

  it("rejects text", () => {
    expect(getErrorMessage(createEnvironment({ REQUEST_TIMEOUT_MS: "fast" }))).toContain("REQUEST_TIMEOUT_MS");
  });
});

describe("loadConfig SYMBOL_REFRESH_INTERVAL_MS", () => {
  it("accepts the lower bound and larger values", () => {
    expect(loadConfig(createEnvironment({ SYMBOL_REFRESH_INTERVAL_MS: "10000" })).symbolRefreshIntervalMs).toBe(10000);
    expect(loadConfig(createEnvironment({ SYMBOL_REFRESH_INTERVAL_MS: "1800000" })).symbolRefreshIntervalMs).toBe(
      1800000,
    );
  });

  it("rejects values below the lower bound", () => {
    expect(getErrorMessage(createEnvironment({ SYMBOL_REFRESH_INTERVAL_MS: "9999" }))).toContain(
      "SYMBOL_REFRESH_INTERVAL_MS",
    );
  });

  it("rejects text", () => {
    expect(getErrorMessage(createEnvironment({ SYMBOL_REFRESH_INTERVAL_MS: "x" }))).toContain(
      "SYMBOL_REFRESH_INTERVAL_MS",
    );
  });
});

describe("loadConfig OBSERVATION_GAP_LIMIT_MS", () => {
  it("accepts the lower bound and larger values", () => {
    expect(loadConfig(createEnvironment({ OBSERVATION_GAP_LIMIT_MS: "1000" })).observationGapLimitMs).toBe(1000);
    expect(loadConfig(createEnvironment({ OBSERVATION_GAP_LIMIT_MS: "500000" })).observationGapLimitMs).toBe(500000);
  });

  it("rejects values below the lower bound", () => {
    expect(getErrorMessage(createEnvironment({ OBSERVATION_GAP_LIMIT_MS: "999" }))).toContain(
      "OBSERVATION_GAP_LIMIT_MS",
    );
  });

  it("rejects text", () => {
    expect(getErrorMessage(createEnvironment({ OBSERVATION_GAP_LIMIT_MS: "x" }))).toContain("OBSERVATION_GAP_LIMIT_MS");
  });
});

describe("loadConfig FLUSH_INTERVAL_MS", () => {
  it("accepts both bounds", () => {
    expect(loadConfig(createEnvironment({ FLUSH_INTERVAL_MS: "100" })).flushIntervalMs).toBe(100);
    expect(loadConfig(createEnvironment({ FLUSH_INTERVAL_MS: "60000" })).flushIntervalMs).toBe(60000);
  });

  it("rejects values outside the range", () => {
    expect(getErrorMessage(createEnvironment({ FLUSH_INTERVAL_MS: "99" }))).toContain("FLUSH_INTERVAL_MS");
    expect(getErrorMessage(createEnvironment({ FLUSH_INTERVAL_MS: "60001" }))).toContain("FLUSH_INTERVAL_MS");
  });

  it("rejects text", () => {
    expect(getErrorMessage(createEnvironment({ FLUSH_INTERVAL_MS: "soon" }))).toContain("FLUSH_INTERVAL_MS");
  });
});

describe("loadConfig telegram", () => {
  it("builds the config when both variables are set", () => {
    expect(
      loadConfig(createEnvironment({ TELEGRAM_BOT_TOKEN: BOT_TOKEN_VALUE, TELEGRAM_CHAT_ID_LIST: " 1 , 2 " })).telegram,
    ).toEqual({ botToken: BOT_TOKEN_VALUE, chatIdList: ["1", "2"] });
  });

  it("rejects a token without a chat list", () => {
    expect(getErrorMessage(createEnvironment({ TELEGRAM_BOT_TOKEN: BOT_TOKEN_VALUE }))).toContain(
      "TELEGRAM_CHAT_ID_LIST",
    );
  });

  it("rejects a chat list without a token", () => {
    expect(getErrorMessage(createEnvironment({ TELEGRAM_CHAT_ID_LIST: "1" }))).toContain("TELEGRAM_BOT_TOKEN");
  });

  it("rejects a chat list with an empty part", () => {
    expect(
      getErrorMessage(createEnvironment({ TELEGRAM_BOT_TOKEN: BOT_TOKEN_VALUE, TELEGRAM_CHAT_ID_LIST: "1,,2" })),
    ).toContain("TELEGRAM_CHAT_ID_LIST");
  });
});

describe("loadConfig LOG_LEVEL", () => {
  it("accepts every level", () => {
    for (const level of ["fatal", "error", "warn", "info", "debug", "trace"]) {
      expect(loadConfig(createEnvironment({ LOG_LEVEL: level })).logLevel).toBe(level);
    }
  });

  it("rejects an unknown level", () => {
    expect(getErrorMessage(createEnvironment({ LOG_LEVEL: "verbose" }))).toContain("LOG_LEVEL");
  });
});

describe("loadConfig error text", () => {
  it("names every problem at once", () => {
    const message = getErrorMessage({
      WEIGHT_BUDGET_PER_ADDRESS: "0",
      REQUEST_TIMEOUT_MS: "5",
      LOG_LEVEL: "loud",
    });

    expect(message).toContain("DATABASE_URL");
    expect(message).toContain("SOURCE_ADDRESS_LIST");
    expect(message).toContain("WEIGHT_BUDGET_PER_ADDRESS");
    expect(message).toContain("REQUEST_TIMEOUT_MS");
    expect(message).toContain("LOG_LEVEL");
  });

  it("does not contain the database url or the bot token", () => {
    const message = getErrorMessage({
      DATABASE_URL: "mysql://secretUser:secretPassword9@127.0.0.1:5432/oi",
      SOURCE_ADDRESS_LIST: "not-an-address",
      TELEGRAM_BOT_TOKEN: BOT_TOKEN_VALUE,
      TELEGRAM_CHAT_ID_LIST: "1,,2",
      WEIGHT_BUDGET_PER_ADDRESS: "secretNumberValue",
    });

    expect(message).toContain("DATABASE_URL");
    expect(message).not.toContain("secretUser");
    expect(message).not.toContain("secretPassword9");
    expect(message).not.toContain("secretBotTokenValue");
    expect(message).not.toContain("secretNumberValue");
    expect(message).not.toContain("not-an-address");
  });
});

describe("loadConfig upper bounds of intervals", () => {
  it("accepts the SYMBOL_REFRESH_INTERVAL_MS upper bound and rejects one more", () => {
    expect(loadConfig(createEnvironment({ SYMBOL_REFRESH_INTERVAL_MS: "3600000" })).symbolRefreshIntervalMs).toBe(
      3600000,
    );
    expect(getErrorMessage(createEnvironment({ SYMBOL_REFRESH_INTERVAL_MS: "3600001" }))).toContain(
      "SYMBOL_REFRESH_INTERVAL_MS",
    );
  });

  it("rejects a 400-digit SYMBOL_REFRESH_INTERVAL_MS", () => {
    expect(getErrorMessage(createEnvironment({ SYMBOL_REFRESH_INTERVAL_MS: "9".repeat(400) }))).toContain(
      "SYMBOL_REFRESH_INTERVAL_MS",
    );
  });

  it("accepts the OBSERVATION_GAP_LIMIT_MS upper bound and rejects one more", () => {
    expect(loadConfig(createEnvironment({ OBSERVATION_GAP_LIMIT_MS: "600000" })).observationGapLimitMs).toBe(600000);
    expect(getErrorMessage(createEnvironment({ OBSERVATION_GAP_LIMIT_MS: "600001" }))).toContain(
      "OBSERVATION_GAP_LIMIT_MS",
    );
  });

  it("rejects a 400-digit OBSERVATION_GAP_LIMIT_MS", () => {
    expect(getErrorMessage(createEnvironment({ OBSERVATION_GAP_LIMIT_MS: "9".repeat(400) }))).toContain(
      "OBSERVATION_GAP_LIMIT_MS",
    );
  });
});

describe("loadConfig DATABASE_URL shape", () => {
  it("rejects a value without slashes", () => {
    const message = getErrorMessage(createEnvironment({ DATABASE_URL: "postgres:foo" }));

    expect(message).toContain("DATABASE_URL");
    expect(message).not.toContain("postgres:foo");
  });

  it("rejects an empty host", () => {
    expect(getErrorMessage(createEnvironment({ DATABASE_URL: "postgres://" }))).toContain("DATABASE_URL");
  });

  it("rejects a missing database name", () => {
    expect(getErrorMessage(createEnvironment({ DATABASE_URL: "postgres://user:secret@127.0.0.1:5432" }))).toContain(
      "DATABASE_URL",
    );
    expect(getErrorMessage(createEnvironment({ DATABASE_URL: "postgres://user:secret@127.0.0.1:5432/" }))).toContain(
      "DATABASE_URL",
    );
  });

  it("accepts a value with query parameters", () => {
    const databaseUrl = "postgres://user:secret@127.0.0.1:5432/db?sslmode=disable";

    expect(loadConfig(createEnvironment({ DATABASE_URL: databaseUrl })).databaseUrl).toBe(databaseUrl);
  });

  it("does not put the rejected value into the error text", () => {
    const message = getErrorMessage(
      createEnvironment({ DATABASE_URL: "postgres://user:secretPassword9@127.0.0.1:5432/" }),
    );

    expect(message).toContain("DATABASE_URL");
    expect(message).not.toContain("secretPassword9");
  });
});

describe("loadConfig whitespace-only values", () => {
  it("treats a whitespace-only DATABASE_URL as missing", () => {
    expect(getErrorMessage(createEnvironment({ DATABASE_URL: "   " }))).toContain("DATABASE_URL: is required");
  });

  it("treats a whitespace-only SOURCE_ADDRESS_LIST as missing", () => {
    expect(getErrorMessage(createEnvironment({ SOURCE_ADDRESS_LIST: "  " }))).toContain(
      "SOURCE_ADDRESS_LIST: is required",
    );
  });

  it("treats two whitespace-only telegram variables as no telegram", () => {
    expect(loadConfig(createEnvironment({ TELEGRAM_BOT_TOKEN: "  ", TELEGRAM_CHAT_ID_LIST: " " })).telegram).toBeNull();
  });

  it("rejects a whitespace-only chat list next to a set token", () => {
    expect(
      getErrorMessage(createEnvironment({ TELEGRAM_BOT_TOKEN: BOT_TOKEN_VALUE, TELEGRAM_CHAT_ID_LIST: "  " })),
    ).toContain("TELEGRAM_CHAT_ID_LIST");
  });

  it("rejects a whitespace-only token next to a set chat list", () => {
    expect(getErrorMessage(createEnvironment({ TELEGRAM_BOT_TOKEN: "  ", TELEGRAM_CHAT_ID_LIST: "1" }))).toContain(
      "TELEGRAM_BOT_TOKEN",
    );
  });
});

describe("loadConfig sweep polling settings", () => {
  it("accepts both polling modes and rejects another value", () => {
    expect(loadConfig(createEnvironment({ POLL_MODE: "sweep" })).pollMode).toBe("sweep");
    expect(loadConfig(createEnvironment({ POLL_MODE: "round" })).pollMode).toBe("round");
    expect(getErrorMessage(createEnvironment({ POLL_MODE: "burst" }))).toContain("POLL_MODE");
  });

  it("accepts dense window bounds and rejects values outside them", () => {
    expect(
      loadConfig(createEnvironment({ DENSE_WINDOW_START_MS: "0", DENSE_WINDOW_END_MS: "1" })).denseWindowStartMs,
    ).toBe(0);
    expect(getErrorMessage(createEnvironment({ DENSE_WINDOW_START_MS: "-1" }))).toContain("DENSE_WINDOW_START_MS");
    expect(getErrorMessage(createEnvironment({ DENSE_WINDOW_END_MS: "60000" }))).toContain("DENSE_WINDOW_END_MS");
    expect(getErrorMessage(createEnvironment({ SWEEP_END_GUARD_MS: "30001" }))).toContain("SWEEP_END_GUARD_MS");
    expect(getErrorMessage(createEnvironment({ SWEEP_END_GUARD_MS: "x" }))).toContain("SWEEP_END_GUARD_MS");
  });

  it("accepts the dense share bounds and rejects values outside them", () => {
    expect(loadConfig(createEnvironment({ DENSE_SWEEP_SHARE_PERCENT: "1" })).denseSweepSharePercent).toBe(1);
    expect(loadConfig(createEnvironment({ DENSE_SWEEP_SHARE_PERCENT: "100" })).denseSweepSharePercent).toBe(100);
    expect(getErrorMessage(createEnvironment({ DENSE_SWEEP_SHARE_PERCENT: "0" }))).toContain(
      "DENSE_SWEEP_SHARE_PERCENT",
    );
    expect(getErrorMessage(createEnvironment({ DENSE_SWEEP_SHARE_PERCENT: "101" }))).toContain(
      "DENSE_SWEEP_SHARE_PERCENT",
    );
    expect(getErrorMessage(createEnvironment({ DENSE_SWEEP_SHARE_PERCENT: "x" }))).toContain(
      "DENSE_SWEEP_SHARE_PERCENT",
    );
  });

  it("requires the dense window start to be before its end", () => {
    expect(getErrorMessage(createEnvironment({ DENSE_WINDOW_START_MS: "10000" }))).toContain("DENSE_WINDOW_END_MS");
    expect(getErrorMessage(createEnvironment({ DENSE_WINDOW_START_MS: "12000" }))).toContain("DENSE_WINDOW_END_MS");
  });

  it("requires the dense window end to be before the end guard", () => {
    expect(getErrorMessage(createEnvironment({ DENSE_WINDOW_END_MS: "58500", SWEEP_END_GUARD_MS: "1500" }))).toContain(
      "SWEEP_END_GUARD_MS",
    );
    expect(
      loadConfig(createEnvironment({ DENSE_WINDOW_END_MS: "58000", SWEEP_END_GUARD_MS: "1500" })).denseWindowEndMs,
    ).toBe(58000);
  });
});
