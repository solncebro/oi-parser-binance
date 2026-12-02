import { createAccessControl, Markup } from "@solncebro/telegram-engine";
import type { CommandConfig, Context } from "@solncebro/telegram-engine";

import { BotReportEnum } from "./bot.types.js";
import { WARNING_MARK, escapeText, limitFreeText } from "./botMarkup.js";
import type { CommandBot, CreateCommandBotArgs, ReportCommand } from "./commandBot.types.js";
import { buildMenuText } from "./menuText.js";
import { isMessageNotModifiedError } from "./messageNotModified.js";
import { createReplyRateLimiter } from "./replyRateLimiter.js";
import { toSafeErrorText } from "./safeErrorText.js";

const REPLY_MIN_INTERVAL_MS = 2000;
const MENU_COMMAND = "menu";
const PARSE_MODE = "MarkdownV2";
const REPORT_CALLBACK_PREFIX = "report:";
const REFRESH_CALLBACK_PREFIX = "refresh:";
const MENU_CALLBACK_DATA = "menu";
const REFRESH_BUTTON_LABEL = "🔄 Refresh";
const MENU_BUTTON_LABEL = "☰ Menu";
const UPDATED_HINT = "Updated";
const NO_CHANGES_HINT = "No changes";
const TOO_FREQUENT_HINT = "Too frequent, try again in a moment";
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
  [BotReportEnum.Status]: "📋 Status",
  [BotReportEnum.Gaps]: "🕳 Gaps",
  [BotReportEnum.Lag]: "⏱ Lag",
  [BotReportEnum.Problems]: "⚠️ Problems",
};
const MENU_ROW_LIST: BotReportEnum[][] = [
  [BotReportEnum.Status, BotReportEnum.Gaps],
  [BotReportEnum.Lag, BotReportEnum.Problems],
];

function readChatId(context: Context): string {
  return String(context.chat?.id ?? "");
}

function parseCallbackReport(data: string | undefined, prefix: string): BotReportEnum | null {
  if (data?.startsWith(prefix) !== true) {
    return null;
  }

  const reportText = data.slice(prefix.length);

  return REPORT_BY_CALLBACK_TEXT.get(reportText) ?? null;
}

function readCallbackData(context: Context): string | undefined {
  const query = context.callbackQuery;

  return query !== undefined && "data" in query ? query.data : undefined;
}

function buildMenuKeyboard(): ReturnType<typeof Markup.inlineKeyboard> {
  return Markup.inlineKeyboard(
    MENU_ROW_LIST.map((row) =>
      row.map((report) => Markup.button.callback(BUTTON_LABEL_BY_REPORT[report], `${REPORT_CALLBACK_PREFIX}${report}`)),
    ),
  );
}

function buildReportKeyboard(report: BotReportEnum): ReturnType<typeof Markup.inlineKeyboard> {
  return Markup.inlineKeyboard([
    [
      Markup.button.callback(REFRESH_BUTTON_LABEL, `${REFRESH_CALLBACK_PREFIX}${report}`),
      Markup.button.callback(MENU_BUTTON_LABEL, MENU_CALLBACK_DATA),
    ],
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

  async function sendReply(
    context: Context,
    text: string,
    keyboard: ReturnType<typeof Markup.inlineKeyboard>,
  ): Promise<void> {
    try {
      await context.reply(text, { parse_mode: PARSE_MODE, reply_markup: keyboard.reply_markup });
    } catch (error) {
      logger.warn({ errorText: toSafeErrorText(error) }, "Telegram reply failed");
    }
  }

  async function buildReportText(report: BotReportEnum): Promise<string> {
    try {
      return await reports.build(report);
    } catch (error) {
      const errorText = toSafeErrorText(error);

      logger.error({ report, errorText }, "Telegram command failed");

      return `${WARNING_MARK} ${escapeText(`Failed: ${limitFreeText(errorText)}`)}`;
    }
  }

  async function replyWithReport(context: Context, report: BotReportEnum): Promise<void> {
    const text = await buildReportText(report);

    await sendReply(context, text, buildReportKeyboard(report));
  }

  async function replaceReportMessage(context: Context, report: BotReportEnum): Promise<string | undefined> {
    const text = await buildReportText(report);
    const keyboard = buildReportKeyboard(report);

    try {
      await context.editMessageText(text, { parse_mode: PARSE_MODE, reply_markup: keyboard.reply_markup });

      return UPDATED_HINT;
    } catch (error) {
      if (isMessageNotModifiedError(error)) {
        logger.debug({ report }, "Telegram message is already up to date");

        return NO_CHANGES_HINT;
      }

      logger.warn({ errorText: toSafeErrorText(error) }, "Telegram message edit failed");
      await sendReply(context, text, keyboard);

      return undefined;
    }
  }

  async function handleReportCommand(context: Context, report: BotReportEnum): Promise<void> {
    if (!isAllowedChat(context) || !isRateAllowed(context, report)) {
      return;
    }

    await replyWithReport(context, report);
  }

  async function sendMenu(context: Context): Promise<void> {
    await sendReply(context, buildMenuText(), buildMenuKeyboard());
  }

  async function handleMenuCommand(context: Context): Promise<void> {
    if (!isAllowedChat(context) || !isRateAllowed(context, MENU_COMMAND)) {
      return;
    }

    await sendMenu(context);
  }

  async function answerCallback(context: Context, hint?: string): Promise<void> {
    try {
      await context.answerCbQuery(hint);
    } catch (error) {
      logger.warn({ errorText: toSafeErrorText(error) }, "Telegram callback answer failed");
    }
  }

  async function handleReportButton(context: Context, report: BotReportEnum | null): Promise<void> {
    await answerCallback(context);

    if (report === null || !isRateAllowed(context, report)) {
      return;
    }

    await replyWithReport(context, report);
  }

  async function handleRefreshButton(context: Context, report: BotReportEnum): Promise<void> {
    if (!isRateAllowed(context, report)) {
      await answerCallback(context, TOO_FREQUENT_HINT);

      return;
    }

    const hint = await replaceReportMessage(context, report);

    await answerCallback(context, hint);
  }

  async function handleMenuButton(context: Context): Promise<void> {
    await answerCallback(context);

    if (!isRateAllowed(context, MENU_COMMAND)) {
      return;
    }

    await sendMenu(context);
  }

  async function handleCallback(context: Context): Promise<void> {
    if (!isAllowedChat(context)) {
      return;
    }

    const data = readCallbackData(context);

    if (data === MENU_CALLBACK_DATA) {
      await handleMenuButton(context);

      return;
    }

    const refreshReport = parseCallbackReport(data, REFRESH_CALLBACK_PREFIX);

    if (refreshReport === null) {
      await handleReportButton(context, parseCallbackReport(data, REPORT_CALLBACK_PREFIX));

      return;
    }

    await handleRefreshButton(context, refreshReport);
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
