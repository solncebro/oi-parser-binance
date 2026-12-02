import { ExchangeOutcomeEnum } from "../shared/oiParser.types.js";
import type {
  AddressChannel,
  AddressStateChange,
  ExchangeRequest,
  ExchangeResponse,
  RequestReport,
} from "../shared/oiParser.types.js";
import type { CreateAddressChannelArgs } from "./addressChannel.types.js";

function createFailedResponse<Value>(error: unknown): ExchangeResponse<Value> {
  const now = Date.now();

  return {
    outcome: ExchangeOutcomeEnum.Failed,
    value: null,
    httpStatus: null,
    usedWeight: null,
    retryAfterMs: null,
    errorCode: null,
    errorText: error instanceof Error ? error.message : String(error),
    sentAt: now,
    receivedAt: now,
  };
}

function createAddressChannel(args: CreateAddressChannelArgs): AddressChannel {
  const { client, limiter, events, maxInFlightCount } = args;
  let inFlightCount = 0;

  function isSendAllowed(): boolean {
    return limiter.isSendAllowed(Date.now()) && inFlightCount < maxInFlightCount;
  }

  function getPausedUntil(): number | null {
    const pausedUntil = limiter.getPausedUntil();

    if (pausedUntil === null || pausedUntil <= Date.now()) {
      return null;
    }

    return pausedUntil;
  }

  function notifyStateChanged(change: AddressStateChange): void {
    try {
      events.onAddressStateChanged(change);
    } catch {
      return;
    }
  }

  function notifyRequestFinished(report: RequestReport): void {
    try {
      events.onRequestFinished(report);
    } catch {
      return;
    }
  }

  async function execute<Value>(request: ExchangeRequest<Value>): Promise<ExchangeResponse<Value>> {
    inFlightCount += 1;

    try {
      return await request(client);
    } catch (error) {
      return createFailedResponse<Value>(error);
    } finally {
      inFlightCount -= 1;
    }
  }

  async function send<Value>(request: ExchangeRequest<Value>): Promise<ExchangeResponse<Value> | null> {
    const resumeChange = limiter.takeResumeChange(Date.now());

    if (resumeChange !== null) {
      notifyStateChanged(resumeChange);
    }

    if (!isSendAllowed()) {
      return null;
    }

    const response = await execute(request);
    const stateChange = limiter.registerResponse(response, Date.now());

    notifyRequestFinished({
      sourceAddress: client.sourceAddress,
      outcome: response.outcome,
      httpStatus: response.httpStatus,
      usedWeight: response.usedWeight,
      durationMs: response.receivedAt - response.sentAt,
    });

    if (stateChange !== null) {
      notifyStateChanged(stateChange);
    }

    return response;
  }

  return { sourceAddress: client.sourceAddress, isSendAllowed, getPausedUntil, send };
}

export { createAddressChannel };
