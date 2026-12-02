import type { ChatDeliveryErrorArgs } from "./chatDeliveryError.types.js";

class ChatDeliveryError extends Error {
  readonly failedChatIdList: string[];
  readonly deliveredChatCount: number;

  constructor(args: ChatDeliveryErrorArgs) {
    super(args.message);
    this.name = "ChatDeliveryError";
    this.failedChatIdList = args.failedChatIdList;
    this.deliveredChatCount = args.deliveredChatCount;
  }
}

export { ChatDeliveryError };
