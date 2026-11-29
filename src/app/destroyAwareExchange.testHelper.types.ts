import type { ScriptedExchange, ScriptedRequestKindEnum } from "./scriptedExchange.testHelper.types.js";

enum DestroyReplyEnum {
  Banned = "banned",
  Failed = "failed",
}

interface CreateDestroyAwareExchangeArgs {
  exchange: ScriptedExchange;
  destroyReply: DestroyReplyEnum;
  bannedRetryAfterMs: number;
}

interface HeldRequestRecord {
  sourceAddress: string;
  kind: ScriptedRequestKindEnum;
}

interface DestroyAwareExchange {
  exchange: ScriptedExchange;
  holdKind: ScriptedRequestKindEnum | null;
  holdSourceAddress: string | null;
  readonly heldRequestList: HeldRequestRecord[];
}

export { DestroyReplyEnum };
export type { CreateDestroyAwareExchangeArgs, DestroyAwareExchange };
