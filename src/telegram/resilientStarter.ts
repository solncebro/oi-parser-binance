import type { ResilientStarter, ResilientStarterArgs } from "./resilientStarter.types.js";
import { describeError } from "./telegramErrorText.js";

function createResilientStarter(args: ResilientStarterArgs): ResilientStarter {
  const { attempt, label, logger, retryDelayMs } = args;
  let retryTimer: NodeJS.Timeout | null = null;
  let isStopped = false;

  function scheduleRetry(): void {
    if (isStopped || retryTimer !== null) {
      return;
    }

    retryTimer = setTimeout(() => {
      retryTimer = null;
      runAttempt().catch(() => undefined);
    }, retryDelayMs);
    retryTimer.unref();
  }

  async function runAttempt(): Promise<void> {
    try {
      await attempt();
    } catch (error) {
      logger.error(
        { errorText: describeError(error) },
        `${label} start attempt failed, retrying in ${String(Math.round(retryDelayMs / 1000))} s`,
      );
      scheduleRetry();
    }
  }

  function stop(): void {
    isStopped = true;

    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  return { start: runAttempt, requestRetry: scheduleRetry, stop };
}

export { createResilientStarter };
