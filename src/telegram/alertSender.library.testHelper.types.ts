interface TelegramApiCall {
  method: string;
  payload: Record<string, unknown>;
}

interface InstallTelegramApiSpyArgs {
  apiCallList: TelegramApiCall[];
  failingChatIdList: string[];
}

export type { InstallTelegramApiSpyArgs, TelegramApiCall };
