const BOT_TOKEN_PATTERN = /bot\d+:[A-Za-z0-9_-]+/g;

function maskBotToken(text: string): string {
  return text.replace(BOT_TOKEN_PATTERN, "bot***");
}

function describeError(error: unknown): string {
  return maskBotToken(error instanceof Error ? error.message : String(error));
}

export { describeError, maskBotToken };
