import type { AddressChannelEvents, BinancePublicClient } from "../shared/oiParser.types.js";
import type { AddressLimiter } from "./addressLimiter.types.js";

interface CreateAddressChannelArgs {
  client: BinancePublicClient;
  limiter: AddressLimiter;
  events: AddressChannelEvents;
  maxInFlightCount: number;
}

export type { CreateAddressChannelArgs };
