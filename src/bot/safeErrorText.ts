const MAX_ERROR_TEXT_LENGTH = 200;
const CONNECTION_STRING_PATTERN = /postgres(ql)?:\/\/\S+/gi;
const BOT_TOKEN_PATTERN = /bot\d+:[A-Za-z0-9_-]+/g;
const LINE_BREAK_PATTERN = /\s*[\r\n]+\s*/g;

function toSafeErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);

  return text
    .replace(CONNECTION_STRING_PATTERN, "postgres://***")
    .replace(BOT_TOKEN_PATTERN, "bot***")
    .replace(LINE_BREAK_PATTERN, " ")
    .slice(0, MAX_ERROR_TEXT_LENGTH);
}

export { MAX_ERROR_TEXT_LENGTH, toSafeErrorText };
