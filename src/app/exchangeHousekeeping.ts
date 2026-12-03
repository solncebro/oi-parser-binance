import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type { AddressChannel, ExchangeResponse } from "../shared/oiParser.types.js";
import type { HealthMonitor } from "../health/healthMonitor.types.js";
import type { CreateExchangeHousekeepingArgs, ExchangeHousekeeping } from "./exchangeHousekeeping.types.js";

const MIDPOINT_DIVISOR = 2;

function reportClockDrift(response: ExchangeResponse<number>, healthMonitor: HealthMonitor): void {
  if (response.outcome !== ExchangeOutcomeEnum.Ok || response.value === null) {
    return;
  }

  const roundTripMs = Math.max(response.receivedAt - response.sentAt, 0);
  const driftMs = response.value - (response.sentAt + response.receivedAt) / MIDPOINT_DIVISOR;

  healthMonitor.handleClockDrift({
    driftMs: Math.round(driftMs),
    uncertaintyMs: Math.round(roundTripMs / MIDPOINT_DIVISOR),
  });
}

function createExchangeHousekeeping(args: CreateExchangeHousekeepingArgs): ExchangeHousekeeping {
  const { channelList, queue, aggregator, healthMonitor, logger, refreshIntervalMs } = args;
  let isRunning = false;
  let isStopped = false;
  let nextStartIndex = 0;
  let timer: NodeJS.Timeout | null = null;

  function findOpenChannel(): AddressChannel | null {
    return channelList.find((channel) => channel.isSendAllowed()) ?? null;
  }

  async function refreshSymbolListThrough(channel: AddressChannel): Promise<boolean> {
    const response = await channel.send((client) => client.fetchTradingSymbolList());

    if (response === null) {
      return false;
    }

    if (response.outcome !== ExchangeOutcomeEnum.Ok || response.value === null) {
      logger.warn(
        {
          sourceAddress: channel.sourceAddress,
          outcome: response.outcome,
          httpStatus: response.httpStatus,
          errorText: response.errorText,
        },
        "Symbol list request failed",
      );

      return false;
    }

    const diff = queue.replaceSymbolList(response.value);

    for (const symbol of diff.removedSymbolList) {
      aggregator.forgetSymbol(symbol);
    }

    logger.info(
      {
        symbolCount: response.value.length,
        addedSymbolList: diff.addedSymbolList,
        removedSymbolList: diff.removedSymbolList,
      },
      "Symbol list refreshed",
    );

    return true;
  }

  async function refreshThroughRotation(): Promise<AddressChannel | null> {
    const channelCount = channelList.length;
    const startIndex = nextStartIndex;
    let attemptedCount = 0;

    nextStartIndex = (startIndex + 1) % Math.max(channelCount, 1);

    for (let offset = 0; offset < channelCount; offset += 1) {
      const channel = channelList[(startIndex + offset) % channelCount];

      if (isStopped) {
        return null;
      }

      if (!channel?.isSendAllowed()) {
        continue;
      }

      attemptedCount += 1;

      if (await refreshSymbolListThrough(channel)) {
        return channel;
      }
    }

    if (attemptedCount > 0 && !isStopped) {
      logger.warn({ attemptedCount }, "Symbol list refresh failed on every open channel, the previous list is kept");
    }

    return null;
  }

  async function refreshSymbolList(): Promise<boolean> {
    return (await refreshThroughRotation()) !== null;
  }

  async function runPass(): Promise<void> {
    const timeChannel = (await refreshThroughRotation()) ?? findOpenChannel();

    if (timeChannel === null || isStopped) {
      return;
    }

    const timeResponse = await timeChannel.send((client) => client.fetchServerTime());

    if (timeResponse !== null) {
      reportClockDrift(timeResponse, healthMonitor);
    }
  }

  function scheduleNextPass(): void {
    timer = setTimeout(runScheduledPass, refreshIntervalMs);
  }

  function runScheduledPass(): void {
    timer = null;
    runPass()
      .catch((error: unknown) => {
        logger.error({ err: error }, "Exchange housekeeping pass failed");
      })
      .finally(() => {
        if (isRunning) {
          scheduleNextPass();
        }
      });
  }

  function start(): void {
    if (isRunning || isStopped) {
      return;
    }

    isRunning = true;
    scheduleNextPass();
  }

  function stop(): void {
    isRunning = false;
    isStopped = true;

    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return { start, stop, refreshSymbolList };
}

export { createExchangeHousekeeping, reportClockDrift };
