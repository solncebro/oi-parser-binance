import { createAccessControl, Markup } from "@solncebro/telegram-engine";
import type { CommandConfig, Context } from "@solncebro/telegram-engine";

import { BotReportEnum } from "./bot.types.js";
import type { CommandBot, CreateCommandBotArgs, ReportCommand } from "./commandBot.types.js";
import { createReplyRateLimiter } from "./replyRateLimiter.js";
import { toSafeErrorText } from "./safeErrorText.js";

const REPLY_MIN_INTERVAL_MS = 2000;
const MENU_COMMAND = "menu";
const MENU_TEXT = "Choose a report:";
const CALLBACK_PREFIX = "report:";
const REPORT_COMMAND_LIST: ReportCommand[] = [
  { command: "status", description: "Short state", report: BotReportEnum.Status },
  { command: "gaps", description: "Coins with gaps (last hour)", report: BotReportEnum.Gaps },
  { command: "lag", description: "Most lagging coins now", report: BotReportEnum.Lag },
  { command: "problems", description: "Active problems and recent events", report: BotReportEnum.Problems },
];
const REPORT_BY_CALLBACK_TEXT = new Map<string, BotReportEnum>(
  Object.values(BotReportEnum).map((report) => [report, report]),
);
const BUTTON_LABEL_BY_REPORT: Record<BotReportEnum, string> = {
  [BotReportEnum.Status]: "Status",
  [BotReportEnum.Gaps]: "Gaps",
  [BotReportEnum.Lag]: "Lag",
  [BotReportEnum.Problems]: "Problems",
};

function readChatId(context: Context): string {
  return String(context.chat?.id ?? "");
}

function parseCallbackReport(data: string | undefined): BotReportEnum | null {
  if (data?.startsWith(CALLBACK_PREFIX) !== true) {
    return null;
  }

  const reportText = data.slice(CALLBACK_PREFIX.length);

  return REPORT_BY_CALLBACK_TEXT.get(reportText) ?? null;
}

function readCallbackData(context: Context): string | undefined {
  const query = context.callbackQuery;

  return query !== undefined && "data" in query ? query.data : undefined;
}

function buildMenuKeyboard(): ReturnType<typeof Markup.inlineKeyboard> {
  return Markup.inlineKeyboard([
    Object.values(BotReportEnum).map((report) =>
      Markup.button.callback(BUTTON_LABEL_BY_REPORT[report], `${CALLBACK_PREFIX}${report}`),
    ),
  ]);
}

function createCommandBot(args: CreateCommandBotArgs): CommandBot {
  const { chatIdList, reports, logger } = args;
  const accessControl = createAccessControl({ allowedPeerList: chatIdList, shouldAllowAllWhenEmpty: false });
  const rateLimiter = createReplyRateLimiter(REPLY_MIN_INTERVAL_MS);

  function isAllowedChat(context: Context): boolean {
    const chatId = readChatId(context);

    if (accessControl.isAllowedPeer(chatId)) {
      return true;
    }

    logger.debug({ chatId }, "Telegram message from a chat outside TELEGRAM_CHAT_ID_LIST ignored");

    return false;
  }

  function isRateAllowed(context: Context, key: string): boolean {
    if (rateLimiter.tryAcquire(`${readChatId(context)}:${key}`)) {
      return true;
    }

    logger.debug({ chatId: readChatId(context), key }, "Telegram command ignored: too frequent");

    return false;
  }

  async function sendReply(context: Context, text: string): Promise<void> {
    try {
      await context.reply(text);
    } catch (error) {
      logger.warn({ errorText: toSafeErrorText(error) }, "Telegram reply failed");
    }
  }

  async function replyWithReport(context: Context, report: BotReportEnum): Promise<void> {
    let text: string;

    try {
      text = await reports.build(report);
    } catch (error) {
      const errorText = toSafeErrorText(error);

      logger.error({ report, errorText }, "Telegram command failed");
      text = `Failed: ${errorText}`;
    }

    await sendReply(context, text);
  }

  async function handleReportCommand(context: Context, report: BotReportEnum): Promise<void> {
    if (!isAllowedChat(context) || !isRateAllowed(context, report)) {
      return;
    }

    await replyWithReport(context, report);
  }

  async function handleMenuCommand(context: Context): Promise<void> {
    if (!isAllowedChat(context) || !isRateAllowed(context, MENU_COMMAND)) {
      return;
    }

    try {
      await context.reply(MENU_TEXT, buildMenuKeyboard());
    } catch (error) {
      logger.warn({ errorText: toSafeErrorText(error) }, "Telegram reply failed");
    }
  }

  async function answerCallback(context: Context): Promise<void> {
    try {
      await context.answerCbQuery();
    } catch (error) {
      logger.warn({ errorText: toSafeErrorText(error) }, "Telegram callback answer failed");
    }
  }

  async function handleCallback(context: Context): Promise<void> {
    if (!isAllowedChat(context)) {
      return;
    }

    await answerCallback(context);

    const report = parseCallbackReport(readCallbackData(context));

    if (report === null || !isRateAllowed(context, report)) {
      return;
    }

    await replyWithReport(context, report);
  }

  function buildCommandConfigList(): CommandConfig[] {
    return [
      ...REPORT_COMMAND_LIST.map((entry) => ({
        command: entry.command,
        description: entry.description,
        handler: (context: Context) => handleReportCommand(context, entry.report),
      })),
      { command: MENU_COMMAND, description: "Show buttons", handler: handleMenuCommand },
    ];
  }

  return {
    startHandler: handleMenuCommand,
    commandConfigList: buildCommandConfigList(),
    callbackQueryHandler: handleCallback,
  };
}

export { createCommandBot };
