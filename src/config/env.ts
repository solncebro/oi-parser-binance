import { isIPv4 } from "node:net";

import { z } from "zod";

import { DEFAULT_HEARTBEAT_FILE_PATH } from "../shared/defaults.js";
import type { AppConfig, IntegerSchemaArgs } from "./env.types.js";

const VARIABLE_NAME_LIST = [
  "DATABASE_URL",
  "SOURCE_ADDRESS_LIST",
  "WEIGHT_BUDGET_PER_ADDRESS",
  "WEIGHT_PAUSE_THRESHOLD",
  "REQUEST_TIMEOUT_MS",
  "SYMBOL_REFRESH_INTERVAL_MS",
  "OBSERVATION_GAP_LIMIT_MS",
  "FLUSH_INTERVAL_MS",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID_LIST",
  "LOG_LEVEL",
  "APP_VERSION",
  "HEARTBEAT_FILE_PATH",
] as const;

const MAX_WEIGHT_BUDGET_PER_ADDRESS = 2200;
const MAX_WEIGHT_PAUSE_THRESHOLD = 2250;
const MIN_PAUSE_MARGIN_OVER_BUDGET = 50;
const DEFAULT_WEIGHT_BUDGET_PER_ADDRESS = 2100;
const DEFAULT_WEIGHT_PAUSE_THRESHOLD = 2250;
const LOG_LEVEL_LIST = ["fatal", "error", "warn", "info", "debug", "trace"] as const;

function splitCommaList(value: string): string[] {
  return value.split(",").map((part) => part.trim());
}

function createIntegerSchema(args: IntegerSchemaArgs) {
  return z
    .string()
    .regex(/^-?\d+$/, { error: "must be an integer" })
    .transform(Number)
    .refine((value) => value >= args.min && value <= args.max, {
      error: `must be an integer between ${String(args.min)} and ${String(args.max)}`,
    });
}

function createCommaListSchema(itemName: string) {
  return z
    .string()
    .transform(splitCommaList)
    .refine((partList) => partList.every((part) => part !== ""), {
      error: `must be a comma-separated list without empty parts (${itemName})`,
    });
}

const sourceAddressListSchema = createCommaListSchema("addresses").superRefine((addressList, context) => {
  if (!addressList.every((address) => address === "" || isIPv4(address))) {
    context.addIssue({ code: "custom", message: "every address must be a valid IPv4 address" });
  }

  if (new Set(addressList).size !== addressList.length) {
    context.addIssue({ code: "custom", message: "addresses must not repeat" });
  }
});

const databaseUrlSchema = z.string().refine(
  (value) => {
    try {
      const { protocol, hostname, pathname } = new URL(value);

      return (protocol === "postgres:" || protocol === "postgresql:") && hostname !== "" && pathname.length > 1;
    } catch {
      return false;
    }
  },
  { error: "must be a postgres:// or postgresql:// URL with a host and a database name" },
);

const environmentSchema = z
  .object({
    DATABASE_URL: databaseUrlSchema,
    SOURCE_ADDRESS_LIST: sourceAddressListSchema,
    WEIGHT_BUDGET_PER_ADDRESS: createIntegerSchema({ min: 1, max: MAX_WEIGHT_BUDGET_PER_ADDRESS }).default(
      DEFAULT_WEIGHT_BUDGET_PER_ADDRESS,
    ),
    WEIGHT_PAUSE_THRESHOLD: createIntegerSchema({
      min: 1 + MIN_PAUSE_MARGIN_OVER_BUDGET,
      max: MAX_WEIGHT_PAUSE_THRESHOLD,
    }).default(DEFAULT_WEIGHT_PAUSE_THRESHOLD),
    REQUEST_TIMEOUT_MS: createIntegerSchema({ min: 1000, max: 60000 }).default(10000),
    SYMBOL_REFRESH_INTERVAL_MS: createIntegerSchema({ min: 10000, max: 3600000 }).default(300000),
    OBSERVATION_GAP_LIMIT_MS: createIntegerSchema({ min: 1000, max: 600000 }).default(30000),
    FLUSH_INTERVAL_MS: createIntegerSchema({ min: 100, max: 60000 }).default(1000),
    TELEGRAM_BOT_TOKEN: z.string().optional(),
    TELEGRAM_CHAT_ID_LIST: createCommaListSchema("chat ids").optional(),
    LOG_LEVEL: z.enum(LOG_LEVEL_LIST, { error: `must be one of: ${LOG_LEVEL_LIST.join(", ")}` }).default("info"),
    APP_VERSION: z.string().default("dev"),
    HEARTBEAT_FILE_PATH: z.string().default(DEFAULT_HEARTBEAT_FILE_PATH),
  })
  .superRefine((environment, context) => {
    if (environment.WEIGHT_PAUSE_THRESHOLD < environment.WEIGHT_BUDGET_PER_ADDRESS + MIN_PAUSE_MARGIN_OVER_BUDGET) {
      context.addIssue({
        code: "custom",
        path: ["WEIGHT_PAUSE_THRESHOLD"],
        message: `must be at least WEIGHT_BUDGET_PER_ADDRESS + ${String(MIN_PAUSE_MARGIN_OVER_BUDGET)}`,
      });
    }

    if (environment.TELEGRAM_BOT_TOKEN !== undefined && environment.TELEGRAM_CHAT_ID_LIST === undefined) {
      context.addIssue({
        code: "custom",
        path: ["TELEGRAM_CHAT_ID_LIST"],
        message: "must be set together with TELEGRAM_BOT_TOKEN",
      });
    }

    if (environment.TELEGRAM_BOT_TOKEN === undefined && environment.TELEGRAM_CHAT_ID_LIST !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["TELEGRAM_BOT_TOKEN"],
        message: "must be set together with TELEGRAM_CHAT_ID_LIST",
      });
    }
  });

function readNormalizedEnvironment(environment: NodeJS.ProcessEnv): Record<string, string> {
  const normalizedEnvironment: Record<string, string> = {};

  for (const name of VARIABLE_NAME_LIST) {
    const trimmedValue = environment[name]?.trim() ?? "";

    if (trimmedValue !== "") {
      normalizedEnvironment[name] = trimmedValue;
    }
  }

  return normalizedEnvironment;
}

function formatIssueList(error: z.ZodError): string {
  const lineList = error.issues.map((issue) => {
    const name = typeof issue.path[0] === "string" ? issue.path[0] : "environment";
    const message = issue.code === "invalid_type" ? "is required" : issue.message;

    return `- ${name}: ${message}`;
  });

  return `Invalid configuration:\n${lineList.join("\n")}`;
}

function loadConfig(environment: NodeJS.ProcessEnv): AppConfig {
  const result = environmentSchema.safeParse(readNormalizedEnvironment(environment));

  if (!result.success) {
    throw new Error(formatIssueList(result.error));
  }

  const parsed = result.data;
  const telegram =
    parsed.TELEGRAM_BOT_TOKEN !== undefined && parsed.TELEGRAM_CHAT_ID_LIST !== undefined
      ? { botToken: parsed.TELEGRAM_BOT_TOKEN, chatIdList: parsed.TELEGRAM_CHAT_ID_LIST }
      : null;

  return {
    databaseUrl: parsed.DATABASE_URL,
    sourceAddressList: parsed.SOURCE_ADDRESS_LIST,
    weightBudgetPerAddress: parsed.WEIGHT_BUDGET_PER_ADDRESS,
    weightPauseThreshold: parsed.WEIGHT_PAUSE_THRESHOLD,
    requestTimeoutMs: parsed.REQUEST_TIMEOUT_MS,
    symbolRefreshIntervalMs: parsed.SYMBOL_REFRESH_INTERVAL_MS,
    observationGapLimitMs: parsed.OBSERVATION_GAP_LIMIT_MS,
    flushIntervalMs: parsed.FLUSH_INTERVAL_MS,
    telegram,
    logLevel: parsed.LOG_LEVEL,
    appVersion: parsed.APP_VERSION,
    heartbeatFilePath: parsed.HEARTBEAT_FILE_PATH,
  };
}

export { loadConfig };
