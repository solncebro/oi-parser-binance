import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AppConfig } from "../config/env.types.js";
import { createMemoryLogger } from "../health/memoryLogger.testHelper.js";
import { createOiParserApp } from "./oiParserApp.js";
import { PollModeEnum } from "../shared/oiParser.types.js";
import { MINUTE_MS } from "../shared/time.js";
import type { AppHarness, CreateAppHarnessArgs, ExpectedKline, WaitUntilArgs } from "./appHarness.testHelper.types.js";
import type { ScriptedPollStep } from "./scriptedExchange.testHelper.types.js";

const WAIT_STEP_MS = 20;

function createAppHarness(args: CreateAppHarnessArgs): AppHarness {
  const heartbeatFilePath = join(tmpdir(), `oi-parser-heartbeat-${randomUUID()}`);
  const memoryLogger = createMemoryLogger();
  const alertTextList: string[] = [];
  const createdClientAddressList: string[] = [];
  const config: AppConfig = {
    databaseUrl: args.databaseUrl,
    sourceAddressList: args.sourceAddressList,
    weightBudgetPerAddress: args.weightBudgetPerAddress ?? 2399,
    weightPauseThreshold: 2400,
    requestTimeoutMs: 1000,
    symbolRefreshIntervalMs: args.symbolRefreshIntervalMs ?? 600_000,
    observationGapLimitMs: 30_000,
    pollMode: args.pollMode ?? PollModeEnum.Round,
    denseWindowStartMs: 1600,
    denseWindowEndMs: 10000,
    denseSweepSharePercent: 50,
    sweepEndGuardMs: 2000,
    flushIntervalMs: args.flushIntervalMs ?? 100,
    telegram: args.telegram ?? null,
    logLevel: "debug",
    appVersion: "test",
    heartbeatFilePath,
  };
  const app = createOiParserApp({
    config,
    logger: memoryLogger.logger,
    dependencies: {
      createClient: (sourceAddress) => {
        createdClientAddressList.push(sourceAddress);

        return args.exchange.createClient(sourceAddress);
      },
      readInterfaceAddressList: () => args.interfaceAddressList,
      createAddressPauseStore: args.createAddressPauseStore,
      createBotDatabase: args.createBotDatabase,
      createDataLagQuery: args.createDataLagQuery,
      createKlineRetentionStore: args.createKlineRetentionStore,
      databaseRetryMs: args.databaseRetryMs,
      databaseNotReadyAlertAfterMs: args.databaseNotReadyAlertAfterMs,
      alertTransport:
        args.isAlertSentByTelegramBot === true
          ? null
          : (args.alertTransport ?? {
              sendText: (text) => {
                alertTextList.push(text);

                return Promise.resolve();
              },
            }),
    },
  });

  async function dispose(): Promise<void> {
    await app.stop();
    await rm(heartbeatFilePath, { force: true });
  }

  return { app, alertTextList, memoryLogger, createdClientAddressList, dispose };
}

async function waitUntil(args: WaitUntilArgs): Promise<void> {
  const deadline = Date.now() + args.timeoutMs;

  while (!(await args.isReady())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for: ${args.description}`);
    }

    await new Promise<void>((resolve) => setTimeout(resolve, WAIT_STEP_MS));
  }
}

function groupStepListByMinute(stepList: ScriptedPollStep[]): Map<number, ScriptedPollStep[]> {
  const stepListByMinute = new Map<number, ScriptedPollStep[]>();
  let lastExchangeTime = Number.NEGATIVE_INFINITY;

  for (const step of stepList) {
    if (step.exchangeTime <= lastExchangeTime) {
      continue;
    }

    lastExchangeTime = step.exchangeTime;

    const minute = Math.floor(step.exchangeTime / MINUTE_MS) * MINUTE_MS;

    stepListByMinute.set(minute, [...(stepListByMinute.get(minute) ?? []), step]);
  }

  return stepListByMinute;
}

function computeExpectedKlineList(symbol: string, stepList: ScriptedPollStep[]): ExpectedKline[] {
  const expectedKlineList: ExpectedKline[] = [];
  let previousMinute: number | null = null;
  let previousClose = 0;

  for (const [minute, minuteStepList] of groupStepListByMinute(stepList)) {
    const openInterestList = minuteStepList.map((step) => step.openInterest);
    const close = openInterestList[openInterestList.length - 1] ?? 0;

    if (previousMinute !== null) {
      for (let filledMinute = previousMinute + MINUTE_MS; filledMinute < minute; filledMinute += MINUTE_MS) {
        expectedKlineList.push({
          symbol,
          time: filledMinute,
          open: previousClose,
          high: previousClose,
          low: previousClose,
          close: previousClose,
        });
      }

      expectedKlineList.push({
        symbol,
        time: minute,
        open: openInterestList[0] ?? 0,
        high: Math.max(...openInterestList),
        low: Math.min(...openInterestList),
        close,
      });
    }

    previousMinute = minute;
    previousClose = close;
  }

  return expectedKlineList;
}

export { computeExpectedKlineList, createAppHarness, waitUntil };
