import type { AddressPauseReasonEnum, AddressStateChange, ExchangeResponse } from "../shared/oiParser.types.js";

interface CreateAddressLimiterArgs {
  sourceAddress: string;
  weightPauseThreshold: number;
}

interface ExchangePause {
  reason: AddressPauseReasonEnum;
  pausedUntil: number | null;
}

interface AddressLimiter {
  isSendAllowed(now: number): boolean;
  registerResponse(response: ExchangeResponse<unknown>, now: number): AddressStateChange | null;
  takeResumeChange(now: number): AddressStateChange | null;
  restorePause(pausedUntil: number, reason: AddressPauseReasonEnum): void;
  getExchangePause(now: number): ExchangePause | null;
  getPausedUntil(): number | null;
  isDisabled(): boolean;
}

interface PauseCandidate {
  until: number;
  reason: AddressPauseReasonEnum;
  detail: string;
}

export type { AddressLimiter, CreateAddressLimiterArgs, ExchangePause, PauseCandidate };
