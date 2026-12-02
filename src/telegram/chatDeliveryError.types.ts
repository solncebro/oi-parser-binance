interface ChatDeliveryErrorArgs {
  message: string;
  failedChatIdList: string[];
  deliveredChatCount: number;
}

export type { ChatDeliveryErrorArgs };
