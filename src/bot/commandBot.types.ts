import type { CommandConfig, Context } from "@solncebro/telegram-engine";
import type { Logger } from "pino";

import type { BotReportEnum } from "./bot.types.js";
import type { BotReports } from "./botReports.types.js";

interface CreateCommandBotArgs {
  chatIdList: string[];
  reports: BotReports;
  logger: Logger;
}

interface CommandBot {
  startHandler: (context: Context) => Promise<void>;
  commandConfigList: CommandConfig[];
  callbackQueryHandler: (context: Context) => Promise<void>;
}

interface ReportCommand {
  command: string;
  description: string;
  report: BotReportEnum;
}

export type { CommandBot, CreateCommandBotArgs, ReportCommand };
