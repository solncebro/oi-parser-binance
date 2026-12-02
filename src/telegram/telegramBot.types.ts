import type { Logger } from "pino";

import type { CommandBot } from "../bot/commandBot.types.js";
import type { TelegramConfig } from "../config/env.types.js";

interface CreateTelegramBotArgs {
  telegram: TelegramConfig;
  logger: Logger;
  startRetryDelayMs?: number;
}

interface TelegramBot {
  sendText(text: string, chatIdList?: string[]): Promise<void>;
  start(commandBot: CommandBot): void;
  stop(): Promise<void>;
}

export type { CreateTelegramBotArgs, TelegramBot };
